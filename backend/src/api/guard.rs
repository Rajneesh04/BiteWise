//! Launch protections: shared-secret check for the frontend proxy, per-client
//! rate limits by route class, a daily token budget and request metrics.
//!
//! All state is in-process. With more than one backend instance, limits and
//! budgets apply per instance.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::extract::{ConnectInfo, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use super::identity::Resolver;
use super::{ApiError, AppState};
use crate::ai::usage::UsageMeter;

/// Header carrying the shared secret between the Next.js proxy and the backend.
pub const KEY_HEADER: &str = "x-bitewise-key";
/// Header carrying the end user's IP, set by the Next.js proxy. Trusted, like
/// the identity headers, only with the valid key or when no key is configured.
pub const CLIENT_IP_HEADER: &str = "x-bitewise-client-ip";

#[derive(Debug, Clone)]
pub struct LaunchSettings {
    /// `BITEWISE_INTERNAL_KEY`. When set, every `/api/*` request and `/metrics` must carry it.
    pub internal_key: Option<String>,
    /// Requests per client per hour; 0 = unlimited.
    pub rate_week_per_hour: u32,
    pub rate_ai_per_hour: u32,
    pub rate_cheap_per_hour: u32,
    /// Provider tokens (input + output) per UTC day; 0 = unlimited.
    pub daily_token_budget: u64,
    /// Whole-week generation deadline.
    pub week_deadline: Duration,
    /// Maximum JSON request body.
    pub body_limit_bytes: usize,
    /// `BITEWISE_IP_SALT`: salt for client IP hashes (falls back to the internal key).
    pub ip_salt: Option<String>,
    /// `BITEWISE_DEV_LOGIN=1`: accept users from the frontend's dev sign-in
    /// (`dev:*` subjects). Refused together with `BITEWISE_REQUIRE_DATABASE`.
    pub dev_login: bool,
}

impl LaunchSettings {
    /// No key, no limits. Used by tests and as the base for [`Self::from_env`].
    pub fn permissive() -> Self {
        Self {
            internal_key: None,
            rate_week_per_hour: 0,
            rate_ai_per_hour: 0,
            rate_cheap_per_hour: 0,
            daily_token_budget: 0,
            week_deadline: Duration::from_secs(300),
            body_limit_bytes: 512 * 1024,
            ip_salt: None,
            dev_login: false,
        }
    }

    /// Salt for IP hashes: `BITEWISE_IP_SALT`, else the internal key, else a fixed dev value.
    pub fn salt(&self) -> &str {
        self.ip_salt.as_deref().or(self.internal_key.as_deref()).unwrap_or("bitewise-dev-salt")
    }

    pub fn from_env() -> Result<Self, String> {
        fn num<T: std::str::FromStr>(name: &str, default: &str) -> Result<T, String> {
            let v = std::env::var(name).ok().filter(|v| !v.trim().is_empty()).unwrap_or_else(|| default.to_string());
            v.trim().parse::<T>().map_err(|_| format!("invalid {name}: {v}"))
        }
        let key = std::env::var("BITEWISE_INTERNAL_KEY").ok().map(|k| k.trim().to_string()).filter(|k| !k.is_empty());
        if let Some(k) = &key
            && k.len() < 16
        {
            return Err("BITEWISE_INTERNAL_KEY must be at least 16 characters".into());
        }
        // Without a key, identity headers (x-bitewise-user) would be trusted from any caller,
        // so production deployments (which require the database) must set one.
        let production = std::env::var("BITEWISE_REQUIRE_DATABASE").is_ok_and(|v| matches!(v.trim(), "1" | "true" | "yes"));
        if production && key.is_none() {
            return Err("BITEWISE_INTERNAL_KEY is required when BITEWISE_REQUIRE_DATABASE is set".into());
        }
        let dev_login = std::env::var("BITEWISE_DEV_LOGIN").is_ok_and(|v| v.trim() == "1");
        if production && dev_login {
            return Err("BITEWISE_DEV_LOGIN=1 must not be combined with BITEWISE_REQUIRE_DATABASE (anyone could sign in as anyone)".into());
        }
        let deadline: u64 = num("BITEWISE_WEEK_DEADLINE_SECS", "150")?;
        if deadline == 0 {
            return Err("BITEWISE_WEEK_DEADLINE_SECS must be greater than 0".into());
        }
        Ok(Self {
            internal_key: key,
            rate_week_per_hour: num("BITEWISE_RATE_WEEK_PER_HOUR", "10")?,
            rate_ai_per_hour: num("BITEWISE_RATE_AI_PER_HOUR", "60")?,
            rate_cheap_per_hour: num("BITEWISE_RATE_CHEAP_PER_HOUR", "300")?,
            daily_token_budget: num("BITEWISE_DAILY_TOKEN_BUDGET", "0")?,
            week_deadline: Duration::from_secs(deadline),
            body_limit_bytes: num::<usize>("BITEWISE_BODY_LIMIT_KB", "512")? * 1024,
            ip_salt: std::env::var("BITEWISE_IP_SALT").ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty()),
            dev_login,
        })
    }
}

/// Cost class of a route, for rate limiting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RouteClass {
    /// Whole-week generation (many model calls).
    Week,
    /// A handful of model calls.
    Ai,
    /// No model calls.
    Cheap,
}

impl RouteClass {
    fn label(self) -> &'static str {
        match self {
            RouteClass::Week => "week",
            RouteClass::Ai => "ai",
            RouteClass::Cheap => "cheap",
        }
    }
}

pub fn classify(path: &str) -> RouteClass {
    match path {
        "/api/week" | "/api/week/stream" => RouteClass::Week,
        "/api/menu" | "/api/week/meals/swap" => RouteClass::Ai,
        p if p.starts_with("/api/recipes/") && (p.ends_with("/regenerate") || p.ends_with("/substitutions")) => RouteClass::Ai,
        _ => RouteClass::Cheap,
    }
}

/// Fixed one-hour windows per (client, class).
#[derive(Default)]
pub struct RateLimiter {
    windows: Mutex<HashMap<(String, RouteClass), (Instant, u32)>>,
}

const WINDOW: Duration = Duration::from_secs(3600);

impl RateLimiter {
    /// `Err(seconds until the window resets)` when the client is over `limit`.
    pub fn check(&self, client: &str, class: RouteClass, limit: u32) -> Result<(), u64> {
        if limit == 0 {
            return Ok(());
        }
        let now = Instant::now();
        let mut map = self.windows.lock().unwrap_or_else(|e| e.into_inner());
        if map.len() > 50_000 {
            map.retain(|_, (start, _)| now.duration_since(*start) < WINDOW);
        }
        let entry = map.entry((client.to_string(), class)).or_insert((now, 0));
        if now.duration_since(entry.0) >= WINDOW {
            *entry = (now, 0);
        }
        if entry.1 >= limit {
            let left = WINDOW.saturating_sub(now.duration_since(entry.0)).as_secs().max(1);
            return Err(left);
        }
        entry.1 += 1;
        Ok(())
    }
}

/// Daily provider-token budget, measured from the usage meter.
pub struct TokenBudget {
    limit: u64,
    meter: Option<Arc<UsageMeter>>,
    /// (UTC day number, meter total at the start of that day)
    day: Mutex<(u64, u64)>,
}

fn utc_now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

impl TokenBudget {
    pub fn new(limit: u64, meter: Option<Arc<UsageMeter>>) -> Self {
        let total = meter.as_ref().map(|m| total_tokens(m)).unwrap_or(0);
        Self { limit, meter, day: Mutex::new((utc_now_secs() / 86_400, total)) }
    }

    /// Tokens used so far today (UTC).
    pub fn used_today(&self) -> u64 {
        let Some(m) = &self.meter else { return 0 };
        let total = total_tokens(m);
        let today = utc_now_secs() / 86_400;
        let mut day = self.day.lock().unwrap_or_else(|e| e.into_inner());
        if day.0 != today {
            *day = (today, total);
        }
        total.saturating_sub(day.1)
    }

    /// `Err(seconds until midnight UTC)` when today's budget is spent.
    pub fn check(&self) -> Result<(), u64> {
        if self.limit == 0 || self.used_today() < self.limit {
            return Ok(());
        }
        Err(86_400 - utc_now_secs() % 86_400)
    }
}

fn total_tokens(m: &UsageMeter) -> u64 {
    let s = m.snapshot();
    s.input_tokens + s.output_tokens
}

/// Counters exposed at `/metrics` (Prometheus text format).
#[derive(Default)]
pub struct Metrics {
    pub requests_week: AtomicU64,
    pub requests_ai: AtomicU64,
    pub requests_cheap: AtomicU64,
    pub unauthorized: AtomicU64,
    pub rate_limited: AtomicU64,
    pub budget_rejected: AtomicU64,
    pub weeks_ok: AtomicU64,
    pub weeks_failed: AtomicU64,
    pub weeks_timed_out: AtomicU64,
    pub weeks_cancelled: AtomicU64,
    pub week_millis_sum: AtomicU64,
    pub week_variety_cells_after: AtomicU64,
    pub week_dishes_rejected: AtomicU64,
}

impl Metrics {
    fn count(&self, class: RouteClass) {
        match class {
            RouteClass::Week => &self.requests_week,
            RouteClass::Ai => &self.requests_ai,
            RouteClass::Cheap => &self.requests_cheap,
        }
        .fetch_add(1, Ordering::Relaxed);
    }
}

/// Everything the guard middleware needs, shared across requests.
pub struct Guard {
    pub settings: LaunchSettings,
    pub limiter: RateLimiter,
    pub budget: TokenBudget,
    pub metrics: Metrics,
    pub meter: Option<Arc<UsageMeter>>,
}

impl Guard {
    pub fn new(settings: LaunchSettings, meter: Option<Arc<UsageMeter>>) -> Self {
        Self {
            budget: TokenBudget::new(settings.daily_token_budget, meter.clone()),
            settings,
            limiter: RateLimiter::default(),
            metrics: Metrics::default(),
            meter,
        }
    }

    /// True when the request carries the valid internal key, or no key is
    /// configured. Proxy headers (identity, client IP) are trusted only then.
    pub fn key_ok(&self, headers: &HeaderMap) -> bool {
        match &self.settings.internal_key {
            None => true,
            Some(k) => headers.get(KEY_HEADER).is_some_and(|v| constant_time_eq(v.as_bytes(), k.as_bytes())),
        }
    }

    fn limit_for(&self, class: RouteClass) -> u32 {
        match class {
            RouteClass::Week => self.settings.rate_week_per_hour,
            RouteClass::Ai => self.settings.rate_ai_per_hour,
            RouteClass::Cheap => self.settings.rate_cheap_per_hour,
        }
    }

    /// Prometheus text exposition.
    pub fn render_metrics(&self) -> String {
        let m = &self.metrics;
        let g = |a: &AtomicU64| a.load(Ordering::Relaxed);
        let mut out = String::new();
        let mut line = |name: &str, help: &str, kind: &str, samples: &[(String, u64)]| {
            out.push_str(&format!("# HELP {name} {help}\n# TYPE {name} {kind}\n"));
            for (labels, v) in samples {
                out.push_str(&format!("{name}{labels} {v}\n"));
            }
        };
        line(
            "bitewise_requests_total",
            "API requests by route class.",
            "counter",
            &[
                (format!("{{class=\"{}\"}}", RouteClass::Week.label()), g(&m.requests_week)),
                (format!("{{class=\"{}\"}}", RouteClass::Ai.label()), g(&m.requests_ai)),
                (format!("{{class=\"{}\"}}", RouteClass::Cheap.label()), g(&m.requests_cheap)),
            ],
        );
        line("bitewise_unauthorized_total", "Requests without a valid internal key.", "counter", &[(String::new(), g(&m.unauthorized))]);
        line("bitewise_rate_limited_total", "Requests refused by per-client rate limits.", "counter", &[(String::new(), g(&m.rate_limited))]);
        line(
            "bitewise_budget_rejected_total",
            "Requests refused because the daily token budget was spent.",
            "counter",
            &[(String::new(), g(&m.budget_rejected))],
        );
        line(
            "bitewise_weeks_total",
            "Week generations by outcome.",
            "counter",
            &[
                ("{outcome=\"ok\"}".into(), g(&m.weeks_ok)),
                ("{outcome=\"failed\"}".into(), g(&m.weeks_failed)),
                ("{outcome=\"timeout\"}".into(), g(&m.weeks_timed_out)),
                ("{outcome=\"cancelled\"}".into(), g(&m.weeks_cancelled)),
            ],
        );
        line("bitewise_week_seconds_sum", "Total seconds spent on successful weeks.", "counter", &[(String::new(), g(&m.week_millis_sum) / 1000)]);
        line(
            "bitewise_week_variety_cells_after_total",
            "Cells still breaking variety rules in delivered weeks.",
            "counter",
            &[(String::new(), g(&m.week_variety_cells_after))],
        );
        line(
            "bitewise_week_dishes_rejected_total",
            "Written dishes rejected by safety, diet or time checks.",
            "counter",
            &[(String::new(), g(&m.week_dishes_rejected))],
        );
        if let Some(meter) = &self.meter {
            let s = meter.snapshot();
            line("bitewise_llm_calls_total", "Provider calls.", "counter", &[(String::new(), s.calls)]);
            line("bitewise_llm_failed_calls_total", "Provider calls that failed.", "counter", &[(String::new(), s.failed_calls)]);
            line(
                "bitewise_llm_invalid_responses_total",
                "Provider responses that failed validation.",
                "counter",
                &[(String::new(), s.invalid_responses)],
            );
            line(
                "bitewise_llm_tokens_total",
                "Provider-reported tokens.",
                "counter",
                &[("{direction=\"input\"}".into(), s.input_tokens), ("{direction=\"output\"}".into(), s.output_tokens)],
            );
            line("bitewise_llm_tokens_today", "Tokens used since 00:00 UTC.", "gauge", &[(String::new(), self.budget.used_today())]);
        }
        out
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// The client IP and whether it came from the proxy header: the
/// proxy-supplied one when proxy headers are trusted (`true`), otherwise the
/// TCP peer (`false`; behind the proxy that is the proxy itself).
fn client_id(guard: &Guard, req: &Request) -> (String, bool) {
    if guard.key_ok(req.headers())
        && let Some(ip) = req.headers().get(CLIENT_IP_HEADER).and_then(|v| v.to_str().ok()).map(str::trim).filter(|v| !v.is_empty())
    {
        return (ip.chars().take(64).collect(), true);
    }
    let peer = req.extensions().get::<ConnectInfo<SocketAddr>>().map(|c| c.0.ip().to_string()).unwrap_or_else(|| "unknown".into());
    (peer, false)
}

fn refuse(err: ApiError) -> Response {
    let retry = err.retry_after_secs();
    let mut res = err.into_response();
    if let Some(s) = retry
        && let Ok(v) = HeaderValue::from_str(&s.to_string())
    {
        res.headers_mut().insert(axum::http::header::RETRY_AFTER, v);
    }
    res
}

/// Middleware for `/api/*`: key check, rate limit, daily budget, then the
/// caller's identity ([`super::identity::Caller`]) in request extensions.
pub async fn guard(State(s): State<AppState>, mut req: Request, next: Next) -> Response {
    let g = &s.guard;
    let path = req.uri().path().to_string();
    if !path.starts_with("/api/") {
        return next.run(req).await;
    }
    if !g.key_ok(req.headers()) {
        g.metrics.unauthorized.fetch_add(1, Ordering::Relaxed);
        return refuse(ApiError::new(StatusCode::UNAUTHORIZED, "unauthorized", "Missing or invalid internal key."));
    }
    let class = classify(&path);
    g.metrics.count(class);
    let (client, ip_trusted) = client_id(g, &req);
    if let Err(secs) = g.limiter.check(&client, class, g.limit_for(class)) {
        g.metrics.rate_limited.fetch_add(1, Ordering::Relaxed);
        tracing::info!(class = class.label(), "client rate limited");
        let message = match class {
            RouteClass::Week => "You've generated a lot of weekly menus this hour. Please try again later.",
            _ => "You're going a little fast. Please wait a bit and try again.",
        };
        return refuse(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "too_many_requests", message).retry_after(Some(secs)));
    }
    if class != RouteClass::Cheap
        && let Err(secs) = g.budget.check()
    {
        g.metrics.budget_rejected.fetch_add(1, Ordering::Relaxed);
        tracing::warn!("daily token budget spent");
        return refuse(
            ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "daily_limit", "MenuGoblin is very busy right now. Please try again later.")
                .retry_after(Some(secs)),
        );
    }
    let resolver = Resolver { store: s.store.as_ref(), cache: &s.identity, ent: &s.ent, salt: g.settings.salt(), dev_login: g.settings.dev_login };
    match resolver.resolve(req.headers(), &client, ip_trusted, path == "/api/auth/session").await {
        Ok(caller) => {
            req.extensions_mut().insert(caller);
        }
        Err(e) => {
            tracing::error!(error = %e, "could not resolve caller");
            return refuse(super::quota::unavailable());
        }
    }
    next.run(req).await
}

/// `GET /metrics`. Requires the internal key when one is configured.
pub async fn metrics(State(s): State<AppState>, headers: HeaderMap) -> Response {
    if !s.guard.key_ok(&headers) {
        s.guard.metrics.unauthorized.fetch_add(1, Ordering::Relaxed);
        return StatusCode::UNAUTHORIZED.into_response();
    }
    ([(axum::http::header::CONTENT_TYPE, "text/plain; version=0.0.4")], s.guard.render_metrics()).into_response()
}
