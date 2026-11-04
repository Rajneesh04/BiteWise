//! Launch protections: internal key, rate limits, daily budget, week deadline,
//! streaming progress, metrics and the provider-call cap.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use bitewise_backend::ai::demo::DemoGenerator;
use bitewise_backend::ai::rig_generator::{CompletionBackend, LlmCall, LlmRecipeGenerator};
use bitewise_backend::ai::usage::UsageMeter;
use bitewise_backend::ai::{GenerationContext, GenerationError, RecipeGenerator};
use bitewise_backend::api::guard::{classify, Guard, LaunchSettings, RateLimiter, RouteClass};
use bitewise_backend::api::{router, AppState};
use bitewise_backend::nutrition::{NutritionSource, StaticNutritionDb};
use bitewise_backend::recipes::model::Preferences;
use bitewise_backend::recipes::MenuService;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

const KEY: &str = "0123456789abcdef-test-key";

fn db() -> Arc<dyn NutritionSource> {
    Arc::new(StaticNutritionDb::builtin())
}

fn demo_service() -> Arc<MenuService> {
    let db = db();
    Arc::new(MenuService::new(Arc::new(DemoGenerator::new(db.clone())), db))
}

fn app_with(settings: LaunchSettings, meter: Option<Arc<UsageMeter>>) -> axum::Router {
    router(AppState::new(demo_service(), None).with_guard(Guard::new(settings, meter)))
}

fn week_body() -> Value {
    json!({
        "preferences": {"ingredients": ["paneer", "spinach", "rice", "oats", "banana"], "servings": 2, "max_cook_minutes": 40, "diet": "high_protein_veg"},
        "daily_targets": {"calories": 2200, "protein_g": 140, "carbs_g": 240, "fat_g": 70},
        "meal_slots": ["lunch", "snack", "dinner"]
    })
}

fn menu_body() -> Value {
    json!({"preferences": {"ingredients": ["paneer", "spinach", "rice"], "servings": 2}})
}

async fn send(
    app: &axum::Router,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: Option<Value>,
) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let mut b = Request::builder().method(method).uri(path).header("content-type", "application/json");
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    let req = b.body(body.map(|v| Body::from(v.to_string())).unwrap_or_else(Body::empty)).unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let headers = res.headers().clone();
    let bytes = res.into_body().collect().await.unwrap().to_bytes().to_vec();
    (status, headers, bytes)
}

fn json_of(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes).unwrap_or(Value::Null)
}

#[test]
fn route_classes() {
    assert_eq!(classify("/api/week"), RouteClass::Week);
    assert_eq!(classify("/api/week/stream"), RouteClass::Week);
    assert_eq!(classify("/api/menu"), RouteClass::Ai);
    assert_eq!(classify("/api/week/meals/swap"), RouteClass::Ai);
    assert_eq!(classify("/api/recipes/abc/regenerate"), RouteClass::Ai);
    assert_eq!(classify("/api/recipes/abc/substitutions"), RouteClass::Ai);
    assert_eq!(classify("/api/recipes/abc/swap"), RouteClass::Cheap);
    assert_eq!(classify("/api/health"), RouteClass::Cheap);
}

#[test]
fn rate_limiter_windows_per_client_and_class() {
    let l = RateLimiter::default();
    assert!(l.check("a", RouteClass::Week, 2).is_ok());
    assert!(l.check("a", RouteClass::Week, 2).is_ok());
    let retry = l.check("a", RouteClass::Week, 2).unwrap_err();
    assert!(retry > 3500 && retry <= 3600, "{retry}");
    assert!(l.check("b", RouteClass::Week, 2).is_ok());
    assert!(l.check("a", RouteClass::Ai, 2).is_ok());
    assert!(l.check("a", RouteClass::Week, 0).is_ok(), "0 means unlimited");
}

#[tokio::test]
async fn internal_key_is_required_when_configured() {
    let app = app_with(LaunchSettings { internal_key: Some(KEY.into()), ..LaunchSettings::permissive() }, None);

    let (st, _, body) = send(&app, "POST", "/api/menu", &[], Some(menu_body())).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    assert_eq!(json_of(&body)["error"]["code"], "unauthorized");

    let (st, _, _) = send(&app, "POST", "/api/menu", &[("x-bitewise-key", "wrong-key-of-some-length")], Some(menu_body())).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    let (st, _, body) = send(&app, "POST", "/api/menu", &[("x-bitewise-key", KEY)], Some(menu_body())).await;
    assert_eq!(st, StatusCode::OK, "{}", String::from_utf8_lossy(&body));

    // Platform health checks stay open; metrics do not.
    let (st, _, _) = send(&app, "GET", "/health", &[], None).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _, _) = send(&app, "GET", "/metrics", &[], None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, _, body) = send(&app, "GET", "/metrics", &[("x-bitewise-key", KEY)], None).await;
    assert_eq!(st, StatusCode::OK);
    let text = String::from_utf8(body).unwrap();
    assert!(text.contains("bitewise_unauthorized_total 3"), "{text}");
    assert!(text.contains("bitewise_requests_total{class=\"ai\"} 1"), "{text}");
}

#[test]
fn short_internal_key_is_rejected() {
    // SAFETY: tests in this binary that touch the environment run only here.
    unsafe {
        std::env::set_var("BITEWISE_INTERNAL_KEY", "short");
    }
    assert!(LaunchSettings::from_env().is_err());
    unsafe {
        std::env::remove_var("BITEWISE_INTERNAL_KEY");
    }
    let s = LaunchSettings::from_env().unwrap();
    assert_eq!(s.rate_week_per_hour, 10);
    assert_eq!(s.rate_ai_per_hour, 60);
    assert_eq!(s.week_deadline, Duration::from_secs(150));
    assert!(!s.dev_login);

    // Dev login is refused on a production (database-required) backend.
    unsafe {
        std::env::set_var("BITEWISE_DEV_LOGIN", "1");
    }
    assert!(LaunchSettings::from_env().unwrap().dev_login);
    unsafe {
        std::env::set_var("BITEWISE_INTERNAL_KEY", "0123456789abcdef-prod");
        std::env::set_var("BITEWISE_REQUIRE_DATABASE", "1");
    }
    let err = LaunchSettings::from_env().unwrap_err();
    assert!(err.contains("BITEWISE_DEV_LOGIN"), "{err}");
    unsafe {
        std::env::remove_var("BITEWISE_DEV_LOGIN");
    }
    assert!(LaunchSettings::from_env().is_ok());
    unsafe {
        std::env::remove_var("BITEWISE_REQUIRE_DATABASE");
        std::env::remove_var("BITEWISE_INTERNAL_KEY");
    }
}

#[tokio::test]
async fn rate_limit_uses_the_proxy_ip_only_when_proxy_headers_are_trusted() {
    let settings = LaunchSettings { internal_key: Some(KEY.into()), rate_ai_per_hour: 1, ..LaunchSettings::permissive() };
    let app = app_with(settings, None);
    let alice = [("x-bitewise-key", KEY), ("x-bitewise-client-ip", "203.0.113.1")];
    let bob = [("x-bitewise-key", KEY), ("x-bitewise-client-ip", "203.0.113.2")];

    let (st, _, _) = send(&app, "POST", "/api/menu", &alice, Some(menu_body())).await;
    assert_eq!(st, StatusCode::OK);
    let (st, headers, body) = send(&app, "POST", "/api/menu", &alice, Some(menu_body())).await;
    assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);
    let err = json_of(&body);
    assert_eq!(err["error"]["code"], "too_many_requests");
    assert!(err["error"]["retry_after_secs"].as_u64().unwrap() > 0);
    assert!(headers.get("retry-after").is_some());
    let (st, _, _) = send(&app, "POST", "/api/menu", &bob, Some(menu_body())).await;
    assert_eq!(st, StatusCode::OK);
    // A wrong key never reaches the limiter or the identity headers.
    let (st, _, _) = send(
        &app,
        "POST",
        "/api/menu",
        &[("x-bitewise-key", "wrong-key-of-some-length"), ("x-bitewise-client-ip", "203.0.113.9")],
        Some(menu_body()),
    )
    .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // No key configured (local dev): the header is trusted too.
    let app = app_with(LaunchSettings { rate_ai_per_hour: 1, ..LaunchSettings::permissive() }, None);
    let (st, _, _) = send(&app, "POST", "/api/menu", &[("x-bitewise-client-ip", "1.1.1.1")], Some(menu_body())).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _, _) = send(&app, "POST", "/api/menu", &[("x-bitewise-client-ip", "2.2.2.2")], Some(menu_body())).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _, _) = send(&app, "POST", "/api/menu", &[("x-bitewise-client-ip", "2.2.2.2")], Some(menu_body())).await;
    assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn daily_budget_blocks_model_routes_only() {
    let meter = Arc::new(UsageMeter::default());
    let app = app_with(LaunchSettings { daily_token_budget: 1_000, ..LaunchSettings::permissive() }, Some(meter.clone()));
    let (st, _, _) = send(&app, "POST", "/api/menu", &[], Some(menu_body())).await;
    assert_eq!(st, StatusCode::OK);

    meter.record_tokens(Some(800), Some(300));
    let (st, headers, body) = send(&app, "POST", "/api/week", &[], Some(week_body())).await;
    assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(json_of(&body)["error"]["code"], "daily_limit");
    assert!(headers.get("retry-after").is_some());
    let (st, _, _) = send(&app, "GET", "/api/health", &[], None).await;
    assert_eq!(st, StatusCode::OK);
}

#[tokio::test]
async fn oversized_bodies_are_refused() {
    let app = app_with(LaunchSettings { body_limit_bytes: 1024, ..LaunchSettings::permissive() }, None);
    let big = json!({"preferences": {"ingredients": vec!["spinach"; 400]}});
    let (st, _, _) = send(&app, "POST", "/api/menu", &[], Some(big)).await;
    assert_eq!(st, StatusCode::PAYLOAD_TOO_LARGE);
}

/// Answers every call after `delay`, tracking peak concurrency.
struct SlowState {
    delay: Duration,
    active: AtomicUsize,
    peak: AtomicUsize,
}

#[derive(Clone)]
struct Slow(Arc<SlowState>);

#[async_trait]
impl CompletionBackend for Slow {
    fn vendor(&self) -> &str {
        "fake"
    }
    fn model(&self) -> &str {
        "slow-1"
    }
    async fn complete(&self, _call: LlmCall) -> Result<String, GenerationError> {
        let s = &self.0;
        let now = s.active.fetch_add(1, Ordering::SeqCst) + 1;
        s.peak.fetch_max(now, Ordering::SeqCst);
        tokio::time::sleep(s.delay).await;
        s.active.fetch_sub(1, Ordering::SeqCst);
        Err(GenerationError::Provider("slow backend has no recipes".into()))
    }
}

fn slow(delay: Duration) -> Slow {
    Slow(Arc::new(SlowState { delay, active: AtomicUsize::new(0), peak: AtomicUsize::new(0) }))
}

#[tokio::test]
async fn provider_calls_are_capped_across_requests() {
    let backend = slow(Duration::from_millis(30));
    let generator = Arc::new(LlmRecipeGenerator::new(backend.clone(), Duration::from_secs(5), 1).with_max_inflight(2));
    let ctx = GenerationContext {
        prefs: Preferences { ingredients: vec!["lentils".into()], ..Default::default() },
        vocabulary: vec![],
        avoid_recipe_names: vec![],
        variation: 0,
        retry_feedback: None,
        meal_plan: None,
        avoid_main_proteins: vec![],
        dish_options: vec![],
        dish_notes: vec![],
        user_request: None,
    };
    let calls = (0..6).map(|_| {
        let g = generator.clone();
        let c = ctx.clone();
        tokio::spawn(async move { g.generate_menu(&c, 3).await })
    });
    for h in futures::future::join_all(calls).await {
        assert!(h.unwrap().is_err());
    }
    assert_eq!(backend.0.peak.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn week_deadline_returns_504() {
    let db = db();
    let generator = LlmRecipeGenerator::new(slow(Duration::from_secs(5)), Duration::from_secs(10), 1);
    let service = Arc::new(MenuService::new(Arc::new(generator), db));
    let settings = LaunchSettings { week_deadline: Duration::from_millis(100), ..LaunchSettings::permissive() };
    let app = router(AppState::new(service, None).with_guard(Guard::new(settings, None)));
    let started = std::time::Instant::now();
    let (st, _, body) = send(&app, "POST", "/api/week", &[], Some(week_body())).await;
    assert_eq!(st, StatusCode::GATEWAY_TIMEOUT);
    assert_eq!(json_of(&body)["error"]["code"], "week_timeout");
    assert!(started.elapsed() < Duration::from_secs(2));
}

fn events(body: &[u8]) -> Vec<Value> {
    String::from_utf8_lossy(body).lines().filter(|l| !l.trim().is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect()
}

#[tokio::test]
async fn week_stream_reports_progress_then_the_plan() {
    let app = app_with(LaunchSettings::permissive(), None);
    let (st, headers, body) = send(&app, "POST", "/api/week/stream", &[], Some(week_body())).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(headers.get("content-type").unwrap(), "application/x-ndjson");
    let ev = events(&body);
    let last = ev.last().unwrap();
    assert_eq!(last["type"], "result", "{last}");
    assert_eq!(last["plan"]["days"].as_array().unwrap().len(), 7);
    let writing: Vec<&Value> = ev.iter().filter(|e| e["type"] == "progress" && e["stage"] == "writing").collect();
    assert!(!writing.is_empty());
    let final_writing = writing.last().unwrap();
    assert_eq!(final_writing["done"], final_writing["total"]);
    assert_eq!(final_writing["total"], 21);
}

#[tokio::test]
async fn week_stream_reports_errors_as_events() {
    let app = app_with(LaunchSettings::permissive(), None);
    let mut body = week_body();
    body["meal_slots"] = json!(["dinner"]);
    // Input, feature and quota refusals are plain HTTP errors before the stream starts.
    let (st, _, bytes) = send(&app, "POST", "/api/week/stream", &[], Some(body)).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(json_of(&bytes)["error"]["code"], "invalid_input");

    let db = db();
    let generator = LlmRecipeGenerator::new(slow(Duration::from_secs(5)), Duration::from_secs(10), 1);
    let service = Arc::new(MenuService::new(Arc::new(generator), db));
    let settings = LaunchSettings { week_deadline: Duration::from_millis(100), ..LaunchSettings::permissive() };
    let app = router(AppState::new(service, None).with_guard(Guard::new(settings, None)));
    let (_, _, bytes) = send(&app, "POST", "/api/week/stream", &[], Some(week_body())).await;
    let ev = events(&bytes);
    assert_eq!(ev.first().unwrap()["stage"], "planning");
    let last = ev.last().unwrap();
    assert_eq!(last["status"], 504);
    assert_eq!(last["error"]["code"], "week_timeout");
}

#[tokio::test]
async fn week_metrics_count_outcomes() {
    let guard_settings = LaunchSettings::permissive();
    let state = AppState::new(demo_service(), None).with_guard(Guard::new(guard_settings, None));
    let guard = state.guard.clone();
    let app = router(state);
    let (st, _, _) = send(&app, "POST", "/api/week", &[], Some(week_body())).await;
    assert_eq!(st, StatusCode::OK);
    let text = guard.render_metrics();
    assert!(text.contains("bitewise_weeks_total{outcome=\"ok\"} 1"), "{text}");
    assert!(text.contains("bitewise_requests_total{class=\"week\"} 1"), "{text}");
}
