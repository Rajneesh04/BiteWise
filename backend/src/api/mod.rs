//! HTTP layer: typed requests/responses, error mapping, routing.
//! Contains no nutrition or generation logic.

pub mod guard;

use std::convert::Infallible;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::rejection::JsonRejection;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{middleware, Json, Router};
use serde::{Deserialize, Serialize};

use self::guard::{Guard, LaunchSettings};
use crate::recipes::service::WeekStats;
use crate::recipes::WeekProgress;

use crate::ai::{DraftIngredient, GenerationError};
use crate::nutrition::{Macros, Unit};
use crate::recipes::model::{GenerationSource, MealSlot, Menu, NutritionTargets, PlannedMeal, Preferences, Recipe, SubstituteOption, WeekPlan};
use crate::recipes::{MenuService, ServiceError, WeekRequest, WeekSwapRequest};
use crate::validation::FieldError;

#[derive(Clone)]
pub struct AppState {
    pub service: Arc<MenuService>,
    pub demo_reason: Option<String>,
    pub guard: Arc<Guard>,
}

impl AppState {
    /// State with no key, rate limits or budget (tests, local tools).
    pub fn new(service: Arc<MenuService>, demo_reason: Option<String>) -> Self {
        Self { service, demo_reason, guard: Arc::new(Guard::new(LaunchSettings::permissive(), None)) }
    }

    pub fn with_guard(mut self, guard: Guard) -> Self {
        self.guard = Arc::new(guard);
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

#[derive(Debug, Deserialize)]
pub struct WeekSwapBody {
    #[serde(default)]
    pub preferences: Preferences,
    pub daily_targets: NutritionTargets,
    pub meal_slots: Vec<MealSlot>,
    pub slot: MealSlot,
    /// Per-serving macros of the other meals that day.
    #[serde(default)]
    pub other_meals: Vec<Macros>,
    #[serde(default)]
    pub avoid_recipe_names: Vec<String>,
    #[serde(default)]
    pub variation: u64,
    /// The day's other recipes, so the replacement doesn't repeat their main protein.
    #[serde(default)]
    pub other_recipes: Vec<Recipe>,
    /// What to put in this meal's place ("something with paneer"), up to 300 characters.
    #[serde(default)]
    pub request: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SubstitutionRequest {
    #[serde(default)]
    pub preferences: Preferences,
    pub recipe: Recipe,
    pub ingredient: String,
}

#[derive(Debug, Serialize)]
pub struct SubstitutionResponse {
    pub recipe_id: String,
    pub ingredient: String,
    pub options: Vec<SubstituteOption>,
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
    pub recipe: Recipe,
    pub ingredient: String,
    pub replacement: Replacement,
}

#[derive(Debug, Serialize)]
pub struct HealthResponse {
    pub status: &'static str,
    pub generator: GenerationSource,
    /// Whether demo mode is active. The reason is logged at startup, not exposed.
    pub demo: bool,
    pub nutrition_records: usize,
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
}

#[derive(Debug)]
pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: String,
    fields: Vec<FieldError>,
    retry_after_secs: Option<u64>,
}

impl ApiError {
    fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self { status, code, message: message.into(), fields: Vec::new(), retry_after_secs: None }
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
            ErrorBody { error: ErrorDetail { code: self.code, message: self.message, fields: self.fields, retry_after_secs: self.retry_after_secs } },
        )
    }

    fn week_timeout() -> Self {
        ApiError::new(
            StatusCode::GATEWAY_TIMEOUT,
            "week_timeout",
            "Your week took too long to cook. Try again, or pick fewer meal slots.",
        )
    }
}

impl From<JsonRejection> for ApiError {
    fn from(r: JsonRejection) -> Self {
        if r.status() == StatusCode::PAYLOAD_TOO_LARGE {
            return ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large", "The request is too large.");
        }
        ApiError::new(StatusCode::BAD_REQUEST, "invalid_json", r.body_text())
    }
}

impl From<ServiceError> for ApiError {
    fn from(e: ServiceError) -> Self {
        match e {
            ServiceError::Invalid(fields) => ApiError {
                fields,
                ..ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input", "Some preferences need fixing.")
            },
            ServiceError::Unsafe(m) => ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "unsafe_ingredient", m),
            ServiceError::NotFound(m) => ApiError::new(StatusCode::NOT_FOUND, "not_found", m),
            ServiceError::NoAcceptableRecipe(m) => ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "no_acceptable_recipe", m),
            ServiceError::Generation(g) => match g {
                GenerationError::Timeout => ApiError::new(
                    StatusCode::GATEWAY_TIMEOUT,
                    "provider_timeout",
                    "The BiteWise kitchen took too long to answer. Please try again.",
                ),
                GenerationError::RateLimited { retry_after_secs } => ApiError {
                    retry_after_secs,
                    ..ApiError::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited", "Too many requests to the model provider. Wait a moment and retry.")
                },
                GenerationError::InvalidResponse(_) => ApiError::new(
                    StatusCode::BAD_GATEWAY,
                    "invalid_model_response",
                    "The model returned recipes we couldn't validate. Please try again.",
                ),
                GenerationError::Authentication => ApiError::new(
                    StatusCode::BAD_GATEWAY,
                    "provider_auth",
                    "The model provider rejected the server's credentials.",
                ),
                GenerationError::Provider(_) => {
                    ApiError::new(StatusCode::BAD_GATEWAY, "provider_error", "The model provider had a problem. Please try again.")
                }
            },
        }
    }
}

type ApiResult<T> = Result<Json<T>, ApiError>;

fn id_matches(path_id: &str, recipe: &Recipe) -> Result<(), ApiError> {
    if path_id == recipe.id {
        Ok(())
    } else {
        Err(ApiError::new(StatusCode::BAD_REQUEST, "id_mismatch", "Recipe id in the path does not match the body."))
    }
}

// ---------- handlers ----------

async fn health(State(s): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        generator: s.service.generator().source(),
        demo: s.demo_reason.is_some(),
        nutrition_records: s.service.dataset_size(),
    })
}

async fn create_menu(State(s): State<AppState>, body: Result<Json<MenuRequest>, JsonRejection>) -> ApiResult<Menu> {
    let Json(req) = body?;
    let count = req.count.unwrap_or(3);
    let menu = s.service.generate_menu_for_slot(&req.preferences, req.meal_slot, req.avoid_recipe_names, req.variation, count, req.request).await?;
    Ok(Json(menu))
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

async fn create_week(State(s): State<AppState>, body: Result<Json<WeekBody>, JsonRejection>) -> ApiResult<WeekPlan> {
    let Json(b) = body?;
    tracing::info!(slots = ?b.meal_slots, days = b.days, "generate week plan");
    let req = week_request(b);
    let started = Instant::now();
    let outcome = tokio::time::timeout(s.guard.settings.week_deadline, s.service.generate_week_with_stats(&req)).await;
    record_week(&s.guard, started, &outcome);
    match outcome {
        Ok(r) => Ok(Json(r?.0)),
        Err(_) => Err(ApiError::week_timeout()),
    }
}

/// One NDJSON event on `/api/week/stream`.
#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum WeekEvent {
    Progress(WeekProgress),
    /// Keeps idle proxies from closing the connection.
    Ping,
    Result { plan: Box<WeekPlan> },
    Error { status: u16, #[serde(flatten)] body: ErrorBody },
}

fn ndjson(event: &WeekEvent) -> String {
    let mut line = serde_json::to_string(event).unwrap_or_else(|_| "{\"type\":\"ping\"}".into());
    line.push('\n');
    line
}

/// `POST /api/week/stream`: the same as `/api/week`, as newline-delimited JSON
/// progress events ending in one `result` or `error` event. Generation stops
/// when the client disconnects.
async fn week_stream(State(s): State<AppState>, body: Result<Json<WeekBody>, JsonRejection>) -> Result<Response, ApiError> {
    let Json(b) = body?;
    tracing::info!(slots = ?b.meal_slots, days = b.days, "generate week plan (stream)");
    let req = week_request(b);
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
        loop {
            tokio::select! {
                outcome = &mut work => {
                    record_week(&s.guard, started, &outcome);
                    let event = match outcome {
                        Ok(Ok((plan, _))) => WeekEvent::Result { plan: Box::new(plan) },
                        Ok(Err(e)) => {
                            let (status, body) = ApiError::from(e).body();
                            WeekEvent::Error { status: status.as_u16(), body }
                        }
                        Err(_) => {
                            let (status, body) = ApiError::week_timeout().body();
                            WeekEvent::Error { status: status.as_u16(), body }
                        }
                    };
                    let _ = tx.send(ndjson(&event)).await;
                    break;
                }
                _ = tx.closed() => {
                    // Dropping `work` cancels the in-flight model calls.
                    s.guard.metrics.weeks_cancelled.fetch_add(1, Ordering::Relaxed);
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
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", e.to_string()))
}

async fn swap_week_meal(State(s): State<AppState>, body: Result<Json<WeekSwapBody>, JsonRejection>) -> ApiResult<PlannedMeal> {
    let Json(b) = body?;
    tracing::info!(slot = ?b.slot, "swap week meal");
    let meal = s
        .service
        .swap_week_meal(&WeekSwapRequest {
            preferences: b.preferences,
            daily_targets: b.daily_targets,
            meal_slots: b.meal_slots,
            slot: b.slot,
            other_meals: b.other_meals,
            avoid_recipe_names: b.avoid_recipe_names,
            variation: b.variation,
            other_recipes: b.other_recipes,
            request: b.request,
        })
        .await?;
    Ok(Json(meal))
}

async fn regenerate(
    State(s): State<AppState>,
    Path(id): Path<String>,
    body: Result<Json<RegenerateRequest>, JsonRejection>,
) -> ApiResult<Recipe> {
    let Json(req) = body?;
    tracing::info!(replacing = %id, "regenerate recipe");
    let recipe = s.service.regenerate_recipe_for_slot(&req.preferences, req.meal_slot, req.avoid_recipe_names, req.variation, req.request).await?;
    Ok(Json(recipe))
}

async fn substitutions(
    State(s): State<AppState>,
    Path(id): Path<String>,
    body: Result<Json<SubstitutionRequest>, JsonRejection>,
) -> ApiResult<SubstitutionResponse> {
    let Json(req) = body?;
    id_matches(&id, &req.recipe)?;
    let options = s.service.suggest_substitutions(&req.preferences, &req.recipe, &req.ingredient).await?;
    Ok(Json(SubstitutionResponse { recipe_id: id, ingredient: req.ingredient, options }))
}

async fn swap(State(s): State<AppState>, Path(id): Path<String>, body: Result<Json<SwapRequest>, JsonRejection>) -> ApiResult<Recipe> {
    let Json(req) = body?;
    id_matches(&id, &req.recipe)?;
    let replacement = DraftIngredient { name: req.replacement.name, quantity: req.replacement.quantity, unit: req.replacement.unit };
    let recipe = s.service.swap_ingredient(&req.preferences, &req.recipe, &req.ingredient, replacement)?;
    Ok(Json(recipe))
}
