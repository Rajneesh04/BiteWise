//! HTTP layer: typed requests/responses, error mapping, routing.
//! Contains no nutrition or generation logic.

use std::sync::Arc;

use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use crate::ai::{DraftIngredient, GenerationError};
use crate::nutrition::Unit;
use crate::recipes::model::{GenerationSource, Menu, Preferences, Recipe, SubstituteOption};
use crate::recipes::{MenuService, ServiceError};
use crate::validation::FieldError;

#[derive(Clone)]
pub struct AppState {
    pub service: Arc<MenuService>,
    pub demo_reason: Option<String>,
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/", get(health))
        .route("/health", get(health))
        .route("/api/health", get(health))
        .route("/api/menu", post(create_menu))
        .route("/api/recipes/{id}/regenerate", post(regenerate))
        .route("/api/recipes/{id}/substitutions", post(substitutions))
        .route("/api/recipes/{id}/swap", post(swap))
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
    pub demo_reason: Option<String>,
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
        let body = ErrorBody {
            error: ErrorDetail { code: self.code, message: self.message, fields: self.fields, retry_after_secs: self.retry_after_secs },
        };
        (self.status, Json(body)).into_response()
    }
}

impl From<JsonRejection> for ApiError {
    fn from(r: JsonRejection) -> Self {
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
        demo_reason: s.demo_reason.clone(),
        nutrition_records: s.service.dataset_size(),
    })
}

async fn create_menu(State(s): State<AppState>, body: Result<Json<MenuRequest>, JsonRejection>) -> ApiResult<Menu> {
    let Json(req) = body?;
    let count = req.count.unwrap_or(3);
    let menu = s.service.generate_menu(&req.preferences, req.avoid_recipe_names, req.variation, count).await?;
    Ok(Json(menu))
}

async fn regenerate(
    State(s): State<AppState>,
    Path(id): Path<String>,
    body: Result<Json<RegenerateRequest>, JsonRejection>,
) -> ApiResult<Recipe> {
    let Json(req) = body?;
    tracing::info!(replacing = %id, "regenerate recipe");
    let recipe = s.service.regenerate_recipe(&req.preferences, req.avoid_recipe_names, req.variation).await?;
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
