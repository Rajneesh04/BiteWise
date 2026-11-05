//! HTTP layer: typed requests/responses, error mapping, routing, identity,
//! quotas and response views. Contains no nutrition or generation logic.

pub mod account;
pub mod guard;
pub mod identity;
pub mod library;
pub mod quota;
pub mod view;

use std::convert::Infallible;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::rejection::JsonRejection;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{middleware, Extension, Json, Router};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use self::guard::{Guard, LaunchSettings};
use self::identity::{Caller, IdentityCache};
use self::quota::Reservation;
use crate::ai::{DraftIngredient, GenerationError};
use crate::entitlements::{guest_meal_targets, has_request, is_preset_daily, is_preset_meal, uses_cuisines, EntitlementSettings, Feature, QuotaKind};
use crate::nutrition::{Macros, NutritionReport, NutritionStatus, Unit};
use crate::recipes::model::{GenerationMode, GenerationSource, MealSlot, NutritionTargets, Preferences, Recipe, TargetCheck, TargetStatus, WeekPlan};
use crate::recipes::plan::normalize_slots;
use crate::recipes::service::WeekStats;
use crate::recipes::WeekProgress;
use crate::recipes::{MenuService, ServiceError, WeekRequest, WeekSwapRequest};
use crate::store::{MemoryStore, PlanBody, Store, StoredPlan};
use crate::validation::input::validate_cadence;
use crate::validation::{clean_request, validate_preferences, FieldError};

#[derive(Clone)]
pub struct AppState {
    pub service: Arc<MenuService>,
    pub demo_reason: Option<String>,
    pub guard: Arc<Guard>,
    pub store: Arc<dyn Store>,
    pub ent: Arc<EntitlementSettings>,
    pub identity: Arc<IdentityCache>,
    pub plan_locks: Arc<PlanLocks>,
}

/// Per-plan async locks serialising read-modify-write of a stored plan
/// (meal swaps on different cells of one week must not overwrite each other).
/// In-process only, which is enough because there is one backend instance;
/// with several, this would need a database lock instead.
#[derive(Default)]
pub struct PlanLocks {
    locks: std::sync::Mutex<std::collections::HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

impl PlanLocks {
    pub async fn lock(&self, plan_id: &str) -> tokio::sync::OwnedMutexGuard<()> {
        let m = {
            let mut map = self.locks.lock().unwrap_or_else(|e| e.into_inner());
            if map.len() > 1024 {
                // Drop locks nobody holds or waits for.
                map.retain(|_, l| Arc::strong_count(l) > 1);
            }
            map.entry(plan_id.to_string()).or_default().clone()
        };
        m.lock_owned().await
    }
}

impl AppState {
    /// State with no key, rate limits or budget, an in-memory store and
    /// default entitlements (tests, local tools).
    pub fn new(service: Arc<MenuService>, demo_reason: Option<String>) -> Self {
        Self {
            service,
            demo_reason,
            guard: Arc::new(Guard::new(LaunchSettings::permissive(), None)),
            store: Arc::new(MemoryStore::default()),
            ent: Arc::new(EntitlementSettings::default()),
            identity: Arc::new(IdentityCache::default()),
            plan_locks: Arc::new(PlanLocks::default()),
        }
    }

    pub fn with_guard(mut self, guard: Guard) -> Self {
        self.guard = Arc::new(guard);
        self
    }

    pub fn with_store(mut self, store: Arc<dyn Store>) -> Self {
        self.store = store;
        self
    }

    pub fn with_entitlements(mut self, ent: EntitlementSettings) -> Self {
        self.ent = Arc::new(ent);
        self
    }
}

pub fn router(state: AppState) -> Router {
    let body_limit = state.guard.settings.body_limit_bytes;
    Router::new()
        .route("/", get(health))
        .route("/health", get(health))
        .route("/metrics", get(guard::metrics))
        .route("/api/health", get(health))
        .route("/api/me", get(account::me))
        .route("/api/auth/session", post(account::auth_session))
        .route("/api/plans", get(library::list_plans))
        .route("/api/plans/latest", get(account::latest_plan))
        .route("/api/plans/{id}", get(account::plan_by_id))
        .route("/api/plans/{id}/delete", post(library::delete_plan))
        .route("/api/saved", get(library::saved).post(library::save).layer(DefaultBodyLimit::max(library::SAVED_BODY_MAX_BYTES)))
        .route("/api/saved/import", post(library::import))
        .route("/api/saved/{recipe_id}/delete", post(library::unsave))
        .route("/api/events", post(account::events))
        .route("/api/feedback", post(account::feedback))
        .route("/api/admin/summary", get(account::admin_summary))
        .route("/api/admin/feedback", get(account::admin_feedback))
        .route("/api/menu", post(create_menu))
        .route("/api/week", post(create_week))
        .route("/api/week/stream", post(week_stream))
        .route("/api/week/meals/swap", post(swap_week_meal))
        .route("/api/recipes/{id}/regenerate", post(regenerate))
        .route("/api/recipes/{id}/substitutions", post(substitutions))
        .route("/api/recipes/{id}/swap", post(swap))
        .layer(middleware::from_fn_with_state(state.clone(), guard::guard))
        .layer(DefaultBodyLimit::max(body_limit))
        .with_state(state)
}

// ---------- request / response types ----------

#[derive(Debug, Deserialize)]
pub struct MenuRequest {
    #[serde(default)]
    pub preferences: Preferences,
    /// Dish names to avoid (e.g. the current menu when asking for another).
    #[serde(default)]
    pub avoid_recipe_names: Vec<String>,
    #[serde(default)]
    pub variation: u64,
    #[serde(default)]
    pub count: Option<usize>,
    /// Which meal these recipes are for (single-dish mode).
    #[serde(default)]
    pub meal_slot: Option<MealSlot>,
    /// Free-text wish ("something with paneer", "Masala Dosa"), up to 300 characters.
    #[serde(default)]
    pub request: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RegenerateRequest {
    #[serde(default)]
    pub preferences: Preferences,
    /// Names of the recipes being kept plus the one being replaced.
    #[serde(default)]
    pub avoid_recipe_names: Vec<String>,
    #[serde(default)]
    pub variation: u64,
    #[serde(default)]
    pub meal_slot: Option<MealSlot>,
    #[serde(default)]
    pub request: Option<String>,
}

fn seven() -> usize {
    7
}

#[derive(Debug, Deserialize)]
pub struct WeekBody {
    #[serde(default)]
    pub preferences: Preferences,
    pub daily_targets: NutritionTargets,
    /// The meals eaten each day, e.g. `["lunch", "snack", "dinner"]`. At least two.
    pub meal_slots: Vec<MealSlot>,
    #[serde(default = "seven")]
    pub days: usize,
    #[serde(default)]
    pub variation: u64,
    #[serde(default)]
    pub avoid_recipe_names: Vec<String>,
    /// Free-text wish for the week, up to 300 characters.
    #[serde(default)]
    pub request: Option<String>,
}

/// Swap one meal of a stored week. Preferences, targets, slots and the day's
/// other meals come from the stored plan; older clients' copies of those
/// fields are accepted and ignored.
#[derive(Debug, Deserialize)]
pub struct WeekSwapBody {
    #[serde(default)]
    pub plan_id: Option<String>,
    /// Day index, 0 = Monday.
    #[serde(default)]
    pub day: Option<usize>,
    pub slot: MealSlot,
    #[serde(default)]
    pub variation: u64,
    /// What to put in this meal's place ("something with paneer"), up to 300 characters.
    #[serde(default)]
    pub request: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SubstitutionRequest {
    #[serde(default)]
    pub preferences: Preferences,
    pub recipe: Value,
    pub ingredient: String,
}

#[derive(Debug, Deserialize)]
pub struct Replacement {
    pub name: String,
    pub quantity: f64,
    pub unit: Unit,
}

#[derive(Debug, Deserialize)]
pub struct SwapRequest {
    #[serde(default)]
    pub preferences: Preferences,
    pub recipe: Value,
    pub ingredient: String,
    pub replacement: Replacement,
}

#[derive(Debug, Serialize)]
pub struct HealthResponse {
    pub status: &'static str,
    /// Whether demo mode is active. The reason is logged at startup, not exposed.
    pub demo: bool,
}

// ---------- errors ----------

#[derive(Debug, Serialize)]
struct ErrorBody {
    error: ErrorDetail,
}

#[derive(Debug, Serialize)]
struct ErrorDetail {
    code: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    fields: Vec<FieldError>,
    #[serde(skip_serializing_if = "Option::is_none")]
    retry_after_secs: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    feature: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    quota: Option<Value>,
}

#[derive(Debug)]
pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: String,
    extra: Box<ErrorExtra>,
}

#[derive(Debug, Default)]
struct ErrorExtra {
    fields: Vec<FieldError>,
    retry_after_secs: Option<u64>,
    /// Locked feature (`sign_in_required`).
    feature: Option<&'static str>,
    /// Used-up quota (`sign_in_required`, `quota_exceeded`).
    quota: Option<Value>,
}

impl ApiError {
    fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self { status, code, message: message.into(), extra: Box::default() }
    }

    fn with_fields(mut self, fields: Vec<FieldError>) -> Self {
        self.extra.fields = fields;
        self
    }

    fn retry_after(mut self, secs: Option<u64>) -> Self {
        self.extra.retry_after_secs = secs;
        self
    }

    fn with_feature(mut self, f: &'static str) -> Self {
        self.extra.feature = Some(f);
        self
    }

    fn with_quota(mut self, q: Value) -> Self {
        self.extra.quota = Some(q);
        self
    }

    fn retry_after_secs(&self) -> Option<u64> {
        self.extra.retry_after_secs
    }

    pub fn code(&self) -> &'static str {
        self.code
    }

    pub fn status(&self) -> StatusCode {
        self.status
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, body) = self.body();
        (status, Json(body)).into_response()
    }
}

impl ApiError {
    fn body(self) -> (StatusCode, ErrorBody) {
        (
            self.status,
            ErrorBody {
                error: ErrorDetail {
                    code: self.code,
                    message: self.message,
                    fields: self.extra.fields,
                    retry_after_secs: self.extra.retry_after_secs,
                    feature: self.extra.feature,
                    quota: self.extra.quota,
                },
            },
        )
    }

    fn week_timeout() -> Self {
        ApiError::new(StatusCode::GATEWAY_TIMEOUT, "week_timeout", "Your week took too long to cook. Try again, or pick fewer meal slots.")
    }

    fn unreadable() -> Self {
        ApiError::new(StatusCode::BAD_REQUEST, "invalid_json", "The request couldn't be read.")
    }
}

impl From<JsonRejection> for ApiError {
    fn from(r: JsonRejection) -> Self {
        if r.status() == StatusCode::PAYLOAD_TOO_LARGE {
            return ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large", "The request is too large.");
        }
        tracing::info!(detail = %r.body_text(), "unreadable request body");
        ApiError::unreadable()
    }
}

impl From<ServiceError> for ApiError {
    fn from(e: ServiceError) -> Self {
        match e {
            ServiceError::Invalid(fields) => {
                ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input", "Some preferences need fixing.").with_fields(fields)
            }
            ServiceError::Unsafe(m) => ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "unsafe_ingredient", m),
            ServiceError::NotFound(m) => ApiError::new(StatusCode::NOT_FOUND, "not_found", m),
            ServiceError::NoAcceptableRecipe(m) => {
                tracing::info!(detail = %m, "no acceptable recipe");
                ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "no_acceptable_recipe", "We couldn't find a dish that fits. Try loosening a filter.")
            }
            ServiceError::Generation(g) => {
                tracing::warn!(error = %g, "generation failed");
                match g {
                    GenerationError::Timeout => ApiError::new(
                        StatusCode::GATEWAY_TIMEOUT,
                        "provider_timeout",
                        "The MenuGoblin kitchen took too long to answer. Please try again.",
                    ),
                    GenerationError::RateLimited { retry_after_secs } => {
                        ApiError::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited", "The kitchen is busy right now. Please try again in a minute.")
                            .retry_after(retry_after_secs)
                    }
                    GenerationError::InvalidResponse(_) => ApiError::new(
                        StatusCode::BAD_GATEWAY,
                        "invalid_model_response",
                        "We couldn't put together recipes that pass our checks. Please try again.",
                    ),
                    GenerationError::Authentication => {
                        ApiError::new(StatusCode::BAD_GATEWAY, "provider_auth", "The kitchen is unavailable right now. Please try again later.")
                    }
                    GenerationError::Provider(_) => {
                        ApiError::new(StatusCode::BAD_GATEWAY, "provider_error", "Something went wrong in the kitchen. Please try again.")
                    }
                }
            }
        }
    }
}

type ApiResult = Result<Json<Value>, ApiError>;

fn id_matches(path_id: &str, recipe: &Recipe) -> Result<(), ApiError> {
    if path_id == recipe.id {
        Ok(())
    } else {
        Err(ApiError::new(StatusCode::BAD_REQUEST, "id_mismatch", "Recipe id in the path does not match the body."))
    }
}

fn field_error(field: &str, message: &str) -> ApiError {
    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input", "Some details need fixing.")
        .with_fields(vec![FieldError { field: field.into(), message: message.into() }])
}

/// A recipe sent back by the client. Views omit `source` and may null out
/// `nutrition`/`target_check`; the server recomputes those, so placeholders
/// are filled in before parsing.
fn client_recipe(mut v: Value) -> Result<Recipe, ApiError> {
    let Value::Object(m) = &mut v else { return Err(ApiError::unreadable()) };
    let missing = |m: &serde_json::Map<String, Value>, k: &str| m.get(k).is_none_or(Value::is_null);
    if missing(m, "source") {
        let src = GenerationSource { mode: GenerationMode::Live, provider: String::new(), model: String::new(), prompt_version: None };
        m.insert("source".into(), serde_json::to_value(src).unwrap_or(Value::Null));
    }
    if missing(m, "nutrition") {
        let servings = m.get("servings").and_then(Value::as_u64).unwrap_or(1) as u32;
        let empty = NutritionReport {
            per_serving: Macros::default(),
            total: Macros::default(),
            servings,
            status: NutritionStatus::Unverifiable,
            is_estimate: true,
            unverified_ingredients: Vec::new(),
            lines: Vec::new(),
            notes: Vec::new(),
        };
        m.insert("nutrition".into(), serde_json::to_value(empty).unwrap_or(Value::Null));
    }
    if missing(m, "target_check") {
        let tc = TargetCheck { status: TargetStatus::Unverifiable, calories_delta_pct: None, protein_delta_g: None, explanations: Vec::new() };
        m.insert("target_check".into(), serde_json::to_value(tc).unwrap_or(Value::Null));
    }
    serde_json::from_value(v).map_err(|e| {
        tracing::info!(error = %e, "unreadable recipe in request");
        ApiError::unreadable()
    })
}

// ---------- feature checks ----------

impl AppState {
    /// Single-dish and regenerate checks. Without `custom_targets`, targets
    /// that aren't a goal preset's are replaced by the preset's numbers.
    async fn dish_checks(&self, caller: &Caller, prefs: &mut Preferences, slot: Option<MealSlot>, request: Option<&str>) -> Result<(), ApiError> {
        validate_preferences(prefs).map_err(ServiceError::Invalid)?;
        clean_request(request).map_err(ServiceError::Invalid)?;
        if has_request(request) {
            self.require(caller, Feature::SpecialRequests).await?;
        }
        if uses_cuisines(prefs) {
            self.require(caller, Feature::Cuisines).await?;
        }
        if !self.features(caller).custom_targets && !is_preset_meal(&prefs.targets, slot) {
            prefs.targets = guest_meal_targets(prefs, slot);
        }
        Ok(())
    }

    async fn week_checks(&self, caller: &Caller, req: &WeekRequest) -> Result<(), ApiError> {
        // Input errors first, so a bad request never looks like a used-up quota.
        validate_cadence(&req.meal_slots, &req.daily_targets, req.days).map_err(ServiceError::Invalid)?;
        clean_request(req.request.as_deref()).map_err(ServiceError::Invalid)?;
        self.require_slots(caller, normalize_slots(&req.meal_slots).len()).await?;
        if !is_preset_daily(&req.daily_targets) {
            self.require(caller, Feature::CustomTargets).await?;
        }
        if uses_cuisines(&req.preferences) {
            self.require(caller, Feature::Cuisines).await?;
        }
        if has_request(req.request.as_deref()) {
            self.require(caller, Feature::SpecialRequests).await?;
        }
        Ok(())
    }

    /// Store a generated week, settle the quota and return its view.
    async fn finish_week(&self, caller: &Caller, req: &WeekRequest, plan: WeekPlan, res: Reservation, started: Instant) -> Result<Value, ApiError> {
        let now = Utc::now();
        let stored = StoredPlan {
            id: plan.id.clone(),
            owner_user: caller.user_id(),
            owner_guest: if caller.user.is_some() { None } else { caller.guest },
            body: PlanBody { plan, preferences: req.preferences.clone(), request: req.request.clone() },
            created_at: now,
            updated_at: now,
        };
        if let Err(e) = self.store.save_plan(&stored).await {
            tracing::error!(error = %e, "could not save plan");
            res.release().await;
            self.event(caller, "week_failed", json!({"code": "unavailable"})).await;
            return Err(quota::unavailable());
        }
        res.commit(Some(&stored.id)).await;
        let slots = stored.body.plan.meal_slots.len();
        self.event(caller, "week_generated", json!({"tier": caller.tier.as_str(), "slots": slots, "ms": started.elapsed().as_millis() as u64})).await;
        Ok(view::week(&stored.body.plan, self.features(caller).macros))
    }

    async fn week_failed(&self, caller: &Caller, res: Reservation, err: ApiError) -> ApiError {
        res.release().await;
        self.event(caller, "week_failed", json!({"code": err.code})).await;
        err
    }
}

// ---------- handlers ----------

async fn health(State(s): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse { status: "ok", demo: s.demo_reason.is_some() })
}

async fn create_menu(State(s): State<AppState>, Extension(caller): Extension<Caller>, body: Result<Json<MenuRequest>, JsonRejection>) -> ApiResult {
    let Json(mut req) = body?;
    s.dish_checks(&caller, &mut req.preferences, req.meal_slot, req.request.as_deref()).await?;
    let res = s.reserve(&caller, QuotaKind::Dish).await?;
    let count = req.count.unwrap_or(3);
    match s.service.generate_menu_for_slot(&req.preferences, req.meal_slot, req.avoid_recipe_names, req.variation, count, req.request).await {
        Ok(menu) => {
            res.commit(None).await;
            s.event(&caller, "dish_generated", json!({"tier": caller.tier.as_str()})).await;
            Ok(Json(view::menu(&menu, s.features(&caller).macros)))
        }
        Err(e) => {
            res.release().await;
            Err(e.into())
        }
    }
}

fn week_request(b: WeekBody) -> WeekRequest {
    WeekRequest {
        preferences: b.preferences,
        daily_targets: b.daily_targets,
        meal_slots: b.meal_slots,
        days: b.days,
        variation: b.variation,
        avoid_recipe_names: b.avoid_recipe_names,
        request: b.request,
    }
}

/// Record the outcome of a week generation in the metrics.
fn record_week(g: &Guard, started: Instant, outcome: &Result<Result<(WeekPlan, WeekStats), ServiceError>, tokio::time::error::Elapsed>) {
    let m = &g.metrics;
    match outcome {
        Ok(Ok((_, stats))) => {
            m.weeks_ok.fetch_add(1, Ordering::Relaxed);
            m.week_millis_sum.fetch_add(started.elapsed().as_millis() as u64, Ordering::Relaxed);
            m.week_variety_cells_after.fetch_add(stats.variety_cells_after as u64, Ordering::Relaxed);
            m.week_dishes_rejected.fetch_add(stats.dishes_rejected as u64, Ordering::Relaxed);
        }
        Ok(Err(_)) => {
            m.weeks_failed.fetch_add(1, Ordering::Relaxed);
        }
        Err(_) => {
            m.weeks_timed_out.fetch_add(1, Ordering::Relaxed);
        }
    }
}

async fn create_week(State(s): State<AppState>, Extension(caller): Extension<Caller>, body: Result<Json<WeekBody>, JsonRejection>) -> ApiResult {
    let Json(b) = body?;
    tracing::info!(slots = ?b.meal_slots, days = b.days, "generate week plan");
    let req = week_request(b);
    s.week_checks(&caller, &req).await?;
    let res = s.reserve(&caller, QuotaKind::Week).await?;
    let started = Instant::now();
    let outcome = tokio::time::timeout(s.guard.settings.week_deadline, s.service.generate_week_with_stats(&req)).await;
    record_week(&s.guard, started, &outcome);
    match outcome {
        Ok(Ok((plan, _))) => Ok(Json(s.finish_week(&caller, &req, plan, res, started).await?)),
        Ok(Err(e)) => Err(s.week_failed(&caller, res, e.into()).await),
        Err(_) => Err(s.week_failed(&caller, res, ApiError::week_timeout()).await),
    }
}

/// One NDJSON event on `/api/week/stream`.
#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum WeekEvent {
    Progress(WeekProgress),
    /// Keeps idle proxies from closing the connection.
    Ping,
    Result {
        plan: Box<Value>,
    },
    Error {
        status: u16,
        #[serde(flatten)]
        body: ErrorBody,
    },
}

fn ndjson(event: &WeekEvent) -> String {
    let mut line = serde_json::to_string(event).unwrap_or_else(|_| "{\"type\":\"ping\"}".into());
    line.push('\n');
    line
}

fn error_event(e: ApiError) -> WeekEvent {
    let (status, body) = e.body();
    WeekEvent::Error { status: status.as_u16(), body }
}

/// `POST /api/week/stream`: the same as `/api/week`, as newline-delimited JSON
/// progress events ending in one `result` or `error` event. Feature and quota
/// refusals come back as plain HTTP errors before the stream starts.
/// Generation stops (and the quota is released) when the client disconnects.
async fn week_stream(
    State(s): State<AppState>,
    Extension(caller): Extension<Caller>,
    body: Result<Json<WeekBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Json(b) = body?;
    tracing::info!(slots = ?b.meal_slots, days = b.days, "generate week plan (stream)");
    let req = week_request(b);
    s.week_checks(&caller, &req).await?;
    let res = s.reserve(&caller, QuotaKind::Week).await?;
    let (tx, rx) = tokio::sync::mpsc::channel::<String>(64);

    tokio::spawn(async move {
        let started = Instant::now();
        let progress_tx = tx.clone();
        let progress = move |p: WeekProgress| {
            // Progress is best effort: drop events rather than block generation.
            let _ = progress_tx.try_send(ndjson(&WeekEvent::Progress(p)));
        };
        let work = tokio::time::timeout(s.guard.settings.week_deadline, s.service.generate_week_observed(&req, &progress));
        tokio::pin!(work);
        let mut ping = tokio::time::interval(Duration::from_secs(10));
        ping.tick().await;
        let mut res = Some(res);
        loop {
            tokio::select! {
                outcome = &mut work => {
                    record_week(&s.guard, started, &outcome);
                    let Some(r) = res.take() else { break };
                    let event = match outcome {
                        Ok(Ok((plan, _))) => match s.finish_week(&caller, &req, plan, r, started).await {
                            Ok(v) => WeekEvent::Result { plan: Box::new(v) },
                            Err(e) => error_event(e),
                        },
                        Ok(Err(e)) => error_event(s.week_failed(&caller, r, e.into()).await),
                        Err(_) => error_event(s.week_failed(&caller, r, ApiError::week_timeout()).await),
                    };
                    let _ = tx.send(ndjson(&event)).await;
                    break;
                }
                _ = tx.closed() => {
                    // Dropping `work` cancels the in-flight model calls.
                    s.guard.metrics.weeks_cancelled.fetch_add(1, Ordering::Relaxed);
                    if let Some(r) = res.take() {
                        r.release().await;
                    }
                    tracing::info!("client disconnected; week generation cancelled");
                    break;
                }
                _ = ping.tick() => {
                    let _ = tx.try_send(ndjson(&WeekEvent::Ping));
                }
            }
        }
    });

    let stream = futures::stream::unfold(rx, |mut rx| async move { rx.recv().await.map(|line| (Ok::<_, Infallible>(line), rx)) });
    Response::builder()
        .header(header::CONTENT_TYPE, "application/x-ndjson")
        .header(header::CACHE_CONTROL, "no-cache, no-transform")
        .header("x-accel-buffering", "no")
        .body(Body::from_stream(stream))
        .map_err(|e| {
            tracing::error!(error = %e, "could not start stream");
            ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", "Something went wrong. Please try again.")
        })
}

/// `POST /api/week/meals/swap`: replace one meal of a stored week and persist it.
async fn swap_week_meal(
    State(s): State<AppState>,
    Extension(caller): Extension<Caller>,
    body: Result<Json<WeekSwapBody>, JsonRejection>,
) -> ApiResult {
    let Json(b) = body?;
    let Some(plan_id) = b.plan_id.as_deref().map(str::trim).filter(|p| !p.is_empty()) else {
        return Err(field_error("plan_id", "is required"));
    };
    let stored = s.owned_plan(&caller, plan_id).await?;
    let plan = &stored.body.plan;
    let Some(day) = b.day.filter(|d| *d < plan.days.len()) else {
        return Err(field_error("day", "must be a day of this plan"));
    };
    if !plan.meal_slots.contains(&b.slot) || !plan.days[day].meals.iter().any(|m| m.slot == b.slot) {
        return Err(field_error("slot", "must be one of the plan's meal slots"));
    }
    let with_request = has_request(b.request.as_deref());
    if with_request {
        s.require(&caller, Feature::SpecialRequests).await?;
    }
    tracing::info!(slot = ?b.slot, day, "swap week meal");
    let others: Vec<&crate::recipes::model::PlannedMeal> = plan.days[day].meals.iter().filter(|m| m.slot != b.slot).collect();
    let swap = WeekSwapRequest {
        preferences: stored.body.preferences.clone(),
        daily_targets: plan.daily_targets.clone(),
        meal_slots: plan.meal_slots.clone(),
        slot: b.slot,
        other_meals: others.iter().map(|m| m.recipe.nutrition.per_serving).collect(),
        avoid_recipe_names: plan.days.iter().flat_map(|d| d.meals.iter().map(|m| m.recipe.name.clone())).collect(),
        variation: b.variation,
        other_recipes: others.iter().map(|m| m.recipe.clone()).collect(),
        request: b.request.clone(),
    };
    let res = s.reserve(&caller, QuotaKind::MealSwap).await?;
    let mut outcome = s.service.swap_week_meal(&swap).await;
    if matches!(outcome, Err(ServiceError::NoAcceptableRecipe(_) | ServiceError::Generation(GenerationError::InvalidResponse(_)))) {
        // Nothing new fits beside the whole week: allow a dish from another day,
        // but never one already on this day.
        let day_names = plan.days[day].meals.iter().map(|m| m.recipe.name.clone()).collect();
        outcome = s.service.swap_week_meal(&WeekSwapRequest { avoid_recipe_names: day_names, ..swap }).await;
    }
    let meal = match outcome {
        Ok(m) => m,
        Err(e) => {
            res.release().await;
            return Err(e.into());
        }
    };
    // Apply to the freshest copy, under the plan's lock, so concurrent swaps on other cells survive.
    let plan_lock = s.plan_locks.lock(&stored.id).await;
    let mut latest = match s.store.plan(&stored.id).await {
        Ok(Some(p)) => p,
        // Deleted while the new meal was being written: don't bring it back.
        Ok(None) => {
            drop(plan_lock);
            res.release().await;
            return Err(account::not_found("plan"));
        }
        Err(_) => stored.clone(),
    };
    if let Some(cell) = latest.body.plan.days.get_mut(day).and_then(|d| d.meals.iter_mut().find(|m| m.slot == b.slot)) {
        *cell = meal.clone();
    }
    latest.updated_at = Utc::now();
    if let Err(e) = s.store.save_plan(&latest).await {
        tracing::error!(error = %e, "could not save swapped meal");
        res.release().await;
        return Err(quota::unavailable());
    }
    drop(plan_lock);
    res.commit(Some(&latest.id)).await;
    s.event(&caller, "meal_swap", json!({"tier": caller.tier.as_str(), "with_request": with_request})).await;
    Ok(Json(view::meal(&meal, s.features(&caller).macros)))
}

async fn regenerate(
    State(s): State<AppState>,
    Extension(caller): Extension<Caller>,
    Path(id): Path<String>,
    body: Result<Json<RegenerateRequest>, JsonRejection>,
) -> ApiResult {
    let Json(mut req) = body?;
    tracing::info!(replacing = %id, "regenerate recipe");
    s.dish_checks(&caller, &mut req.preferences, req.meal_slot, req.request.as_deref()).await?;
    let res = s.reserve(&caller, QuotaKind::Dish).await?;
    match s.service.regenerate_recipe_for_slot(&req.preferences, req.meal_slot, req.avoid_recipe_names, req.variation, req.request).await {
        Ok(recipe) => {
            res.commit(None).await;
            s.event(&caller, "dish_generated", json!({"tier": caller.tier.as_str()})).await;
            Ok(Json(view::recipe(&recipe, s.features(&caller).macros)))
        }
        Err(e) => {
            res.release().await;
            Err(e.into())
        }
    }
}

async fn substitutions(
    State(s): State<AppState>,
    Extension(caller): Extension<Caller>,
    Path(id): Path<String>,
    body: Result<Json<SubstitutionRequest>, JsonRejection>,
) -> ApiResult {
    let Json(req) = body?;
    s.require(&caller, Feature::IngredientSwaps).await?;
    let recipe = client_recipe(req.recipe)?;
    id_matches(&id, &recipe)?;
    let res = s.reserve(&caller, QuotaKind::Substitution).await?;
    match s.service.suggest_substitutions(&req.preferences, &recipe, &req.ingredient).await {
        Ok(options) => {
            res.commit(None).await;
            s.event(&caller, "substitution", json!({"tier": caller.tier.as_str()})).await;
            let macros = s.features(&caller).macros;
            let options: Vec<Value> = options.iter().map(|o| view::substitute(o, macros)).collect();
            Ok(Json(json!({"recipe_id": id, "ingredient": req.ingredient, "options": options})))
        }
        Err(e) => {
            res.release().await;
            Err(e.into())
        }
    }
}

async fn swap(
    State(s): State<AppState>,
    Extension(caller): Extension<Caller>,
    Path(id): Path<String>,
    body: Result<Json<SwapRequest>, JsonRejection>,
) -> ApiResult {
    let Json(req) = body?;
    s.require(&caller, Feature::IngredientSwaps).await?;
    let recipe = client_recipe(req.recipe)?;
    id_matches(&id, &recipe)?;
    let replacement = DraftIngredient { name: req.replacement.name, quantity: req.replacement.quantity, unit: req.replacement.unit };
    let recipe = s.service.swap_ingredient(&req.preferences, &recipe, &req.ingredient, replacement)?;
    Ok(Json(view::recipe(&recipe, s.features(&caller).macros)))
}
