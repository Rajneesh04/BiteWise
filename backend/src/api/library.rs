//! "My plans" and saved dishes (freemium.md §9): the caller's plan list and
//! plan deletion, and members' saved dishes kept in their account.

use std::collections::{HashMap, HashSet};

use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use chrono::{Duration, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use super::account::not_found;
use super::identity::Caller;
use super::quota::unavailable;
use super::{client_recipe, field_error, view, ApiError, AppState};
use crate::recipes::model::Recipe;
use crate::recipes::ServiceError;
use crate::store::{PlanCursor, SavedRecipe, StoreError, SAVED_RECIPES_MAX};
use crate::validation::input::valid_recipe_id;

type JsonResult = Result<Json<Value>, ApiError>;

/// Body cap for `POST /api/saved` (one recipe).
pub const SAVED_BODY_MAX_BYTES: usize = 64 * 1024;
pub const PLANS_PAGE_DEFAULT: u32 = 20;
pub const PLANS_PAGE_MAX: u32 = 50;
/// The feature named in `sign_in_required` when a guest calls a saved-dishes endpoint.
pub const SAVED_SYNC: &str = "saved_sync";

fn store_err(what: &'static str) -> impl FnOnce(StoreError) -> ApiError {
    move |e| {
        tracing::error!(error = %e, "{what} failed");
        unavailable()
    }
}

// ---------- plans ----------

/// `GET /api/plans?limit=20&before=<cursor>` → `{items: [PlanSummary], next_before}`.
pub async fn list_plans(State(s): State<AppState>, Extension(caller): Extension<Caller>, Query(q): Query<HashMap<String, String>>) -> JsonResult {
    let limit = q.get("limit").and_then(|v| v.trim().parse::<i64>().ok()).unwrap_or(PLANS_PAGE_DEFAULT as i64).clamp(1, PLANS_PAGE_MAX as i64) as u32;
    let before = match q.get("before").map(|v| v.trim()).filter(|v| !v.is_empty()) {
        None => None,
        Some(text) => Some(PlanCursor::decode(text).ok_or_else(|| field_error("before", "is not a valid cursor"))?),
    };
    let mut items = s.store.list_plans(caller.user_id(), caller.guest, limit + 1, before.as_ref()).await.map_err(store_err("plan list"))?;
    let more = items.len() > limit as usize;
    items.truncate(limit as usize);
    let next_before = if more { items.last().map(|p| PlanCursor::after(p).encode()) } else { None };
    Ok(Json(json!({"items": items, "next_before": next_before})))
}

/// `POST /api/plans/{id}/delete` → 204; 404 unless owned. Usage rows stay (they still count).
pub async fn delete_plan(State(s): State<AppState>, Extension(caller): Extension<Caller>, Path(id): Path<String>) -> Result<Response, ApiError> {
    // Under the plan's lock, so an in-flight meal swap can't write it back.
    let _lock = s.plan_locks.lock(&id).await;
    let deleted = s.store.delete_plan(&id, caller.user_id(), caller.guest).await.map_err(store_err("plan delete"))?;
    if !deleted {
        return Err(not_found("plan"));
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

// ---------- saved dishes ----------

impl AppState {
    /// The member's user id, or 403 `sign_in_required` (`error.feature = "saved_sync"`).
    async fn saved_member(&self, caller: &Caller) -> Result<Uuid, ApiError> {
        if let Some(id) = caller.user_id() {
            return Ok(id);
        }
        self.event(caller, "feature_locked", json!({"feature": SAVED_SYNC, "tier": caller.tier.as_str()})).await;
        Err(ApiError::new(StatusCode::FORBIDDEN, "sign_in_required", "Sign in with Google (it's free) to keep saved dishes on every device.")
            .with_feature(SAVED_SYNC))
    }

    /// Parse, validate and recompute a client recipe. Returns it and the JSON to store.
    fn saved_recipe(&self, v: Value) -> Result<(Recipe, Value), ApiError> {
        let recipe = client_recipe(v)?;
        if !valid_recipe_id(&recipe.id) {
            return Err(field_error("recipe.id", "must be 1–128 letters, digits, '-' or '_'"));
        }
        let recipe = self.service.recheck_saved_recipe(&recipe).map_err(|e| match e {
            ServiceError::Invalid(fields) => {
                ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input", "Some details need fixing.").with_fields(fields)
            }
            other => other.into(),
        })?;
        // Stored with macros (the account may see them later) and without `source`.
        let stored = view::recipe(&recipe, true);
        Ok((recipe, stored))
    }

    /// The member's saved dishes as `[{recipe: Recipe(view), saved_at}]`.
    async fn saved_items(&self, caller: &Caller, user: Uuid) -> Result<Vec<Value>, ApiError> {
        let rows = self.store.saved_recipes(user, SAVED_RECIPES_MAX).await.map_err(store_err("saved list"))?;
        let macros = self.features(caller).macros;
        Ok(rows
            .into_iter()
            .filter_map(|row| match client_recipe(row.recipe) {
                Ok(r) => Some(json!({"recipe": view::recipe(&r, macros), "saved_at": row.saved_at})),
                Err(_) => {
                    tracing::warn!(recipe_id = %row.recipe_id, "unreadable saved recipe skipped");
                    None
                }
            })
            .collect())
    }
}

/// `GET /api/saved` → `{items: [{recipe, saved_at}]}` (members only).
pub async fn saved(State(s): State<AppState>, Extension(caller): Extension<Caller>) -> JsonResult {
    let user = s.saved_member(&caller).await?;
    Ok(Json(json!({"items": s.saved_items(&caller, user).await?})))
}

#[derive(Debug, Deserialize)]
pub struct SaveBody {
    pub recipe: Value,
}

/// `POST /api/saved {recipe}` → 201 `{recipe, saved_at}` (members only; upsert by id).
pub async fn save(
    State(s): State<AppState>,
    Extension(caller): Extension<Caller>,
    body: Result<Json<SaveBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user = s.saved_member(&caller).await?;
    let Json(b) = body?;
    let (recipe, stored) = s.saved_recipe(b.recipe)?;
    let saved_at = Utc::now();
    let item = SavedRecipe { recipe_id: recipe.id.clone(), recipe: stored, saved_at };
    let n = s.store.save_recipes(user, &[item], SAVED_RECIPES_MAX).await.map_err(store_err("save recipe"))?;
    if n == 0 {
        return Err(field_error("recipe", "You can save up to 200 dishes. Remove some first."));
    }
    s.event(&caller, "recipe_saved", json!({})).await;
    let body = json!({"recipe": view::recipe(&recipe, s.features(&caller).macros), "saved_at": saved_at});
    Ok((StatusCode::CREATED, Json(body)).into_response())
}

#[derive(Debug, Deserialize)]
pub struct ImportBody {
    pub recipes: Vec<Value>,
}

/// `POST /api/saved/import {recipes}` → `{imported, skipped, items}` (members only).
/// The array is newest first (the browser's order); invalid entries, repeats
/// and dishes past the 200 cap are skipped.
pub async fn import(State(s): State<AppState>, Extension(caller): Extension<Caller>, body: Result<Json<ImportBody>, JsonRejection>) -> JsonResult {
    let user = s.saved_member(&caller).await?;
    let Json(b) = body?;
    if b.recipes.len() > SAVED_RECIPES_MAX as usize {
        return Err(field_error("recipes", "You can import up to 200 dishes at once."));
    }
    let total = b.recipes.len();
    let now = Utc::now();
    let mut seen = HashSet::new();
    let mut items = Vec::with_capacity(total);
    for v in b.recipes {
        let Ok((recipe, stored)) = s.saved_recipe(v) else { continue };
        if !seen.insert(recipe.id.clone()) {
            continue;
        }
        // Keep the given order: the first entry is the newest.
        let saved_at = now - Duration::microseconds(items.len() as i64);
        items.push(SavedRecipe { recipe_id: recipe.id, recipe: stored, saved_at });
    }
    let imported = s.store.save_recipes(user, &items, SAVED_RECIPES_MAX).await.map_err(store_err("saved import"))? as usize;
    s.event(&caller, "saved_import", json!({"n": imported})).await;
    Ok(Json(json!({"imported": imported, "skipped": total - imported, "items": s.saved_items(&caller, user).await?})))
}

/// `POST /api/saved/{recipe_id}/delete` → 204, also when it wasn't saved (members only).
pub async fn unsave(State(s): State<AppState>, Extension(caller): Extension<Caller>, Path(recipe_id): Path<String>) -> Result<Response, ApiError> {
    let user = s.saved_member(&caller).await?;
    if !valid_recipe_id(&recipe_id) {
        return Err(field_error("recipe_id", "must be 1–128 letters, digits, '-' or '_'"));
    }
    if s.store.delete_saved(user, &recipe_id).await.map_err(store_err("unsave recipe"))? {
        s.event(&caller, "recipe_unsaved", json!({})).await;
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}
