//! Accounts, saved plans, product events, feedback and admin metrics.

use std::collections::HashMap;

use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::guard::RouteClass;
use super::identity::Caller;
use super::quota::unavailable;
use super::{view, ApiError, AppState};
use crate::entitlements::Tier;
use crate::store::{NewFeedback, StoredPlan};
use crate::validation::FieldError;

type JsonResult = Result<Json<Value>, ApiError>;

fn field(field: &str, message: &str) -> FieldError {
    FieldError { field: field.into(), message: message.into() }
}

fn invalid(status: StatusCode, fields: Vec<FieldError>) -> ApiError {
    ApiError::new(status, "invalid_input", "Some details need fixing.").with_fields(fields)
}

pub fn not_found(what: &str) -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "not_found", format!("We couldn't find that {what}."))
}

fn too_many(secs: u64) -> ApiError {
    ApiError::new(StatusCode::TOO_MANY_REQUESTS, "too_many_requests", "You're going a little fast. Please wait a bit and try again.")
        .retry_after(Some(secs))
}

/// True when the caller owns the plan (members: their plans; guests: their unclaimed plans).
pub fn owns(caller: &Caller, p: &StoredPlan) -> bool {
    match (caller.user_id(), caller.guest) {
        (Some(u), _) => p.owner_user == Some(u),
        (None, Some(g)) => p.owner_user.is_none() && p.owner_guest == Some(g),
        (None, None) => false,
    }
}

impl AppState {
    /// A plan the caller owns, or 404.
    pub async fn owned_plan(&self, caller: &Caller, id: &str) -> Result<StoredPlan, ApiError> {
        let plan = self.store.plan(id).await.map_err(|e| {
            tracing::error!(error = %e, "plan lookup failed");
            unavailable()
        })?;
        plan.filter(|p| owns(caller, p)).ok_or_else(|| not_found("plan"))
    }
}

/// `GET /api/me`
pub async fn me(State(s): State<AppState>, Extension(caller): Extension<Caller>) -> JsonResult {
    Ok(Json(s.me(&caller).await?))
}

/// `POST /api/auth/session` (server-to-server from the Next sign-in route):
/// link the guest, move its plans, record the sign-in, return `Me`.
pub async fn auth_session(State(s): State<AppState>, Extension(caller): Extension<Caller>) -> JsonResult {
    let Some(user) = &caller.user else {
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "unauthorized", "Sign-in details are missing."));
    };
    let mut moved = 0;
    if let Some(g) = caller.guest {
        moved = s.store.link_guest(g, user.id, Utc::now()).await.map_err(|e| {
            tracing::error!(error = %e, "could not link guest");
            unavailable()
        })?;
    }
    let name = if caller.user_created { "sign_up" } else { "sign_in" };
    s.event(&caller, name, json!({"plans_moved": moved})).await;
    tracing::info!(event = name, plans_moved = moved, "session");
    Ok(Json(s.me(&caller).await?))
}

/// `GET /api/plans/latest`
pub async fn latest_plan(State(s): State<AppState>, Extension(caller): Extension<Caller>) -> JsonResult {
    let plan = s.store.latest_plan(caller.user_id(), caller.guest).await.map_err(|e| {
        tracing::error!(error = %e, "plan lookup failed");
        unavailable()
    })?;
    let plan = plan.ok_or_else(|| not_found("plan"))?;
    Ok(Json(view::stored_plan(&plan, s.features(&caller).macros)))
}

/// `GET /api/plans/{id}`
pub async fn plan_by_id(State(s): State<AppState>, Extension(caller): Extension<Caller>, Path(id): Path<String>) -> JsonResult {
    let plan = s.owned_plan(&caller, &id).await?;
    Ok(Json(view::stored_plan(&plan, s.features(&caller).macros)))
}

pub const CLIENT_EVENTS: [&str; 15] = [
    "page_view",
    "sign_in_click",
    "sign_in_prompt_view",
    "pdf_download",
    "export_plan",
    "import_plan",
    "paywall_view",
    "pay_interest",
    "feedback_open",
    "grocery_open",
    "tab_view",
    "plans_open",
    "plan_reopen",
    "plan_delete",
    "saved_open",
];
pub const EVENTS_PER_HOUR: u32 = 120;
pub const FEEDBACK_PER_HOUR: u32 = 5;
const PROPS_MAX_BYTES: usize = 1024;

#[derive(Debug, Deserialize)]
pub struct EventBody {
    pub name: String,
    #[serde(default)]
    pub props: Option<Value>,
    #[serde(default)]
    pub path: Option<String>,
}

/// `POST /api/events` → 204.
pub async fn events(
    State(s): State<AppState>,
    Extension(caller): Extension<Caller>,
    body: Result<Json<EventBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Json(b) = body?;
    if !CLIENT_EVENTS.contains(&b.name.as_str()) {
        return Err(invalid(StatusCode::BAD_REQUEST, vec![field("name", "is not a known event")]));
    }
    let mut props: Map<String, Value> = match b.props {
        None | Some(Value::Null) => Map::new(),
        Some(Value::Object(m)) => m,
        Some(_) => return Err(invalid(StatusCode::BAD_REQUEST, vec![field("props", "must be an object")])),
    };
    if props.values().any(|v| !matches!(v, Value::String(_) | Value::Number(_) | Value::Bool(_))) {
        return Err(invalid(StatusCode::BAD_REQUEST, vec![field("props", "values must be strings, numbers or booleans")]));
    }
    if serde_json::to_string(&props).map(|t| t.len()).unwrap_or(usize::MAX) > PROPS_MAX_BYTES {
        return Err(invalid(StatusCode::BAD_REQUEST, vec![field("props", "must be 1 KB or smaller")]));
    }
    if b.name == "pay_interest" && !matches!(props.get("answer").and_then(Value::as_str), Some("yes" | "no")) {
        return Err(invalid(StatusCode::BAD_REQUEST, vec![field("props.answer", "must be \"yes\" or \"no\"")]));
    }
    if let Some(path) = b.path.map(|p| p.trim().chars().take(200).collect::<String>()).filter(|p| !p.is_empty()) {
        props.insert("path".into(), Value::String(path));
    }
    if let Err(secs) = s.guard.limiter.check(&format!("events:{}", caller.subject()), RouteClass::Cheap, EVENTS_PER_HOUR) {
        return Err(too_many(secs));
    }
    s.event(&caller, &b.name, Value::Object(props)).await;
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[derive(Debug, Deserialize)]
pub struct FeedbackBody {
    #[serde(default)]
    pub rating: Option<i64>,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub contact: Option<String>,
    #[serde(default)]
    pub page: Option<String>,
    #[serde(default)]
    pub plan_id: Option<String>,
}

const CATEGORIES: [&str; 4] = ["bug", "idea", "dish", "other"];

/// Plain text: drop control characters except newlines and tabs.
fn plain(text: &str) -> String {
    text.chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).collect::<String>().trim().to_string()
}

fn optional(v: Option<String>, name: &str, max: usize, errors: &mut Vec<FieldError>) -> Option<String> {
    let v = v.map(|t| plain(&t)).filter(|t| !t.is_empty())?;
    if v.chars().count() > max {
        errors.push(field(name, &format!("must be {max} characters or fewer")));
    }
    Some(v)
}

/// `POST /api/feedback` → 201 `{ok:true}`.
pub async fn feedback(
    State(s): State<AppState>,
    Extension(caller): Extension<Caller>,
    body: Result<Json<FeedbackBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Json(b) = body?;
    let mut errors = Vec::new();
    if let Some(r) = b.rating
        && !(1..=5).contains(&r)
    {
        errors.push(field("rating", "must be between 1 and 5"));
    }
    if !CATEGORIES.contains(&b.category.as_str()) {
        errors.push(field("category", "must be bug, idea, dish or other"));
    }
    let message = plain(&b.message);
    let len = message.chars().count();
    if len == 0 {
        errors.push(field("message", "please write a message"));
    } else if len > 2000 {
        errors.push(field("message", "must be 2000 characters or fewer"));
    }
    let contact = optional(b.contact, "contact", 200, &mut errors);
    let page = optional(b.page, "page", 200, &mut errors);
    let plan_id = optional(b.plan_id, "plan_id", 100, &mut errors);
    if !errors.is_empty() {
        return Err(invalid(StatusCode::UNPROCESSABLE_ENTITY, errors));
    }
    if let Err(secs) = s.guard.limiter.check(&format!("feedback:{}", caller.subject()), RouteClass::Cheap, FEEDBACK_PER_HOUR) {
        return Err(too_many(secs));
    }
    let row = NewFeedback {
        ts: Utc::now(),
        user_id: caller.user_id(),
        guest_id: caller.guest,
        rating: b.rating.map(|r| r as i16),
        category: b.category.clone(),
        message,
        contact,
        page,
        plan_id,
    };
    s.store.add_feedback(row).await.map_err(|e| {
        tracing::error!(error = %e, "could not store feedback");
        unavailable()
    })?;
    s.event(&caller, "feedback", json!({"category": b.category})).await;
    Ok((StatusCode::CREATED, Json(json!({"ok": true}))).into_response())
}

fn admin_only(caller: &Caller) -> Result<(), ApiError> {
    if caller.tier == Tier::Admin {
        Ok(())
    } else {
        Err(ApiError::new(StatusCode::NOT_FOUND, "not_found", "Not found."))
    }
}

fn int_param(q: &HashMap<String, String>, key: &str) -> Option<i64> {
    q.get(key).and_then(|v| v.trim().parse::<i64>().ok())
}

/// `GET /api/admin/summary?days=30` (admins only; 404 otherwise).
pub async fn admin_summary(State(s): State<AppState>, Extension(caller): Extension<Caller>, Query(q): Query<HashMap<String, String>>) -> JsonResult {
    admin_only(&caller)?;
    let days = int_param(&q, "days").unwrap_or(30).clamp(1, 90) as u32;
    let summary = s.store.summary(days, Utc::now()).await.map_err(|e| {
        tracing::error!(error = %e, "summary failed");
        unavailable()
    })?;
    Ok(Json(serde_json::to_value(summary).unwrap_or(Value::Null)))
}

/// `GET /api/admin/feedback?limit=50&before=<id>` (admins only; 404 otherwise).
pub async fn admin_feedback(State(s): State<AppState>, Extension(caller): Extension<Caller>, Query(q): Query<HashMap<String, String>>) -> JsonResult {
    admin_only(&caller)?;
    let limit = int_param(&q, "limit").unwrap_or(50).clamp(1, 200) as u32;
    let before = int_param(&q, "before");
    let items = s.store.feedback(limit, before).await.map_err(|e| {
        tracing::error!(error = %e, "feedback list failed");
        unavailable()
    })?;
    let next_before = if items.len() == limit as usize { items.last().map(|i| i.id) } else { None };
    Ok(Json(json!({"items": items, "next_before": next_before})))
}
