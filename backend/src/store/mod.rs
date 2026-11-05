//! Persistence: users, guests, saved plans, quota usage, events and feedback.
//!
//! [`PgStore`] (Postgres via sqlx, runtime queries only) when `DATABASE_URL`
//! is set; otherwise [`MemoryStore`] (dev, tests, e2e).

mod memory;
mod pg;
pub mod summary;

use async_trait::async_trait;
use chrono::{DateTime, Duration, Months, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub use memory::MemoryStore;
pub use pg::PgStore;
pub use summary::AdminSummary;

use crate::entitlements::QuotaKind;
use crate::recipes::model::{MealSlot, Preferences, WeekPlan};

#[derive(Debug, thiserror::Error)]
#[error("storage error: {0}")]
pub struct StoreError(pub String);

impl From<sqlx::Error> for StoreError {
    fn from(e: sqlx::Error) -> Self {
        StoreError(e.to_string())
    }
}

impl From<sqlx::migrate::MigrateError> for StoreError {
    fn from(e: sqlx::migrate::MigrateError) -> Self {
        StoreError(e.to_string())
    }
}

impl From<serde_json::Error> for StoreError {
    fn from(e: serde_json::Error) -> Self {
        StoreError(e.to_string())
    }
}

pub type StoreResult<T> = Result<T, StoreError>;

/// Pending reservations older than this are treated as abandoned (a crashed
/// process cannot release them) and stop counting.
pub const PENDING_TTL_MINUTES: i64 = 15;

pub fn pending_cutoff(now: DateTime<Utc>) -> DateTime<Utc> {
    now - Duration::minutes(PENDING_TTL_MINUTES)
}

// Retention. These are the periods promised on the privacy page
// (frontend/src/app/(legal)/privacy/page.tsx, "How long we keep it"); change
// both together. Account data is deleted on request, by hand.

/// Guests not linked to an account are deleted, with their plans and usage,
/// this many months after their last visit.
pub const GUEST_RETENTION_MONTHS: u32 = 13;
/// Product events, completed usage rows and feedback are deleted after this many months.
pub const EVENT_RETENTION_MONTHS: u32 = 24;
/// How often [`spawn_retention`] runs [`Store::purge_expired`] (also once at startup).
pub const PURGE_EVERY: std::time::Duration = std::time::Duration::from_secs(24 * 3600);

/// (guests last seen before, events/usage/feedback before) for `now`.
pub fn retention_cutoffs(now: DateTime<Utc>) -> (DateTime<Utc>, DateTime<Utc>) {
    let back = |m: u32| now.checked_sub_months(Months::new(m)).unwrap_or(DateTime::<Utc>::MIN_UTC);
    (back(GUEST_RETENTION_MONTHS), back(EVENT_RETENTION_MONTHS))
}

/// Rows removed by [`Store::purge_expired`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PurgeCounts {
    pub guests: u64,
    pub plans: u64,
    pub usage: u64,
    pub events: u64,
    pub feedback: u64,
}

/// Run [`Store::purge_expired`] now and every [`PURGE_EVERY`] (missed ticks skipped).
pub fn spawn_retention(store: std::sync::Arc<dyn Store>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut every = tokio::time::interval(PURGE_EVERY);
        every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            every.tick().await;
            match store.purge_expired(Utc::now()).await {
                Ok(c) => {
                    tracing::info!(guests = c.guests, plans = c.plans, usage = c.usage, events = c.events, feedback = c.feedback, "retention purge")
                }
                Err(e) => tracing::warn!(error = %e, "retention purge failed"),
            }
        }
    })
}

/// Verified identity forwarded by the frontend (`x-bitewise-user`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UserClaims {
    pub sub: String,
    pub email: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub picture: Option<String>,
}

/// What a saved plan row holds.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PlanBody {
    pub plan: WeekPlan,
    pub preferences: Preferences,
    #[serde(default)]
    pub request: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StoredPlan {
    pub id: String,
    pub owner_user: Option<Uuid>,
    pub owner_guest: Option<Uuid>,
    pub body: PlanBody,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Most dishes a member can keep saved in their account.
pub const SAVED_RECIPES_MAX: u32 = 200;

/// One row of `GET /api/plans`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PlanSummary {
    pub id: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub meal_slots: Vec<MealSlot>,
    pub days: usize,
    /// First up to three distinct dish names of day 0, in slot order.
    pub preview: Vec<String>,
    pub request: Option<String>,
}

/// Up to three distinct dish names, in slot order.
pub fn plan_preview(mut meals: Vec<(MealSlot, String)>) -> Vec<String> {
    meals.sort_by_key(|(slot, _)| *slot);
    let mut out: Vec<String> = Vec::new();
    for (_, name) in meals {
        let name = name.trim().to_string();
        if !name.is_empty() && !out.iter().any(|n| n.eq_ignore_ascii_case(&name)) {
            out.push(name);
        }
        if out.len() == 3 {
            break;
        }
    }
    out
}

impl PlanSummary {
    pub fn of(p: &StoredPlan) -> Self {
        let plan = &p.body.plan;
        let day0 = plan.days.first().map(|d| d.meals.iter().map(|m| (m.slot, m.recipe.name.clone())).collect()).unwrap_or_default();
        PlanSummary {
            id: p.id.clone(),
            created_at: p.created_at,
            updated_at: p.updated_at,
            meal_slots: plan.meal_slots.clone(),
            days: plan.days.len(),
            preview: plan_preview(day0),
            request: p.body.request.clone(),
        }
    }
}

/// Position in the plan list: plans strictly older than (`updated_at`, `id`).
/// Microsecond precision (what Postgres keeps).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanCursor {
    pub updated_at_micros: i64,
    pub id: String,
}

impl PlanCursor {
    pub fn after(p: &PlanSummary) -> Self {
        PlanCursor { updated_at_micros: p.updated_at.timestamp_micros(), id: p.id.clone() }
    }

    pub fn updated_at(&self) -> DateTime<Utc> {
        DateTime::from_timestamp_micros(self.updated_at_micros).unwrap_or(DateTime::<Utc>::MIN_UTC)
    }

    /// Opaque text form (`next_before`).
    pub fn encode(&self) -> String {
        use base64::Engine;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(format!("{}|{}", self.updated_at_micros, self.id))
    }

    pub fn decode(text: &str) -> Option<Self> {
        use base64::Engine;
        let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(text.trim()).ok()?;
        let raw = String::from_utf8(raw).ok()?;
        let (micros, id) = raw.split_once('|')?;
        let updated_at_micros = micros.parse::<i64>().ok()?;
        DateTime::from_timestamp_micros(updated_at_micros)?;
        (!id.is_empty() && id.len() <= 200).then(|| PlanCursor { updated_at_micros, id: id.to_string() })
    }
}

/// A dish saved to a member's account. `recipe` is the full recipe JSON
/// (server-calculated nutrition, no `source`).
#[derive(Debug, Clone, PartialEq)]
pub struct SavedRecipe {
    pub recipe_id: String,
    pub recipe: serde_json::Value,
    pub saved_at: DateTime<Utc>,
}

/// One quota unit to reserve.
#[derive(Debug, Clone, PartialEq)]
pub struct ReserveSpec {
    pub subject: String,
    pub kind: QuotaKind,
    /// `None` = unlimited (the row is still recorded).
    pub limit: Option<u32>,
    /// Count uses since this time (`None` = all time).
    pub since: Option<DateTime<Utc>>,
}

#[derive(Debug)]
pub enum ReserveError {
    /// `specs[index]` is used up.
    Exceeded {
        index: usize,
        used: u32,
        oldest: Option<DateTime<Utc>>,
    },
    Store(StoreError),
}

impl From<StoreError> for ReserveError {
    fn from(e: StoreError) -> Self {
        ReserveError::Store(e)
    }
}

impl From<sqlx::Error> for ReserveError {
    fn from(e: sqlx::Error) -> Self {
        ReserveError::Store(e.into())
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct NewEvent {
    pub ts: DateTime<Utc>,
    pub name: String,
    pub user_id: Option<Uuid>,
    pub guest_id: Option<Uuid>,
    pub props: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NewFeedback {
    pub ts: DateTime<Utc>,
    pub user_id: Option<Uuid>,
    pub guest_id: Option<Uuid>,
    pub rating: Option<i16>,
    pub category: String,
    pub message: String,
    pub contact: Option<String>,
    pub page: Option<String>,
    pub plan_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FeedbackItem {
    pub id: i64,
    pub ts: DateTime<Utc>,
    pub rating: Option<i16>,
    pub category: String,
    pub message: String,
    pub contact: Option<String>,
    pub page: Option<String>,
    pub plan_id: Option<String>,
    /// `member` or `guest`.
    pub who: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
}

#[async_trait]
pub trait Store: Send + Sync {
    /// Insert the guest or bump `last_seen_at`. `true` when it was new.
    async fn upsert_guest(&self, id: Uuid, now: DateTime<Utc>) -> StoreResult<bool>;
    /// Insert the user (by `sub`) or refresh profile and `last_seen_at`. Returns (id, created).
    async fn upsert_user(&self, claims: &UserClaims, now: DateTime<Utc>) -> StoreResult<(Uuid, bool)>;
    /// Link a guest to a user and move the guest's plans to the user. Returns plans moved.
    async fn link_guest(&self, guest: Uuid, user: Uuid, now: DateTime<Utc>) -> StoreResult<u64>;

    /// Atomically check every spec and insert one pending usage row per spec.
    /// Serialised per subject; counting includes live pending rows.
    async fn reserve(&self, specs: &[ReserveSpec], now: DateTime<Utc>) -> Result<Vec<i64>, ReserveError>;
    /// Mark reserved rows as done.
    async fn complete(&self, ids: &[i64], plan_id: Option<&str>) -> StoreResult<()>;
    /// Delete reserved rows (failure, cancel, timeout).
    async fn release(&self, ids: &[i64]) -> StoreResult<()>;
    /// Uses counted for a quota since `since`, and the oldest one.
    async fn usage(
        &self,
        subject: &str,
        kind: QuotaKind,
        since: Option<DateTime<Utc>>,
        now: DateTime<Utc>,
    ) -> StoreResult<(u32, Option<DateTime<Utc>>)>;

    /// Insert or replace a plan.
    async fn save_plan(&self, plan: &StoredPlan) -> StoreResult<()>;
    async fn plan(&self, id: &str) -> StoreResult<Option<StoredPlan>>;
    /// Newest plan of a user, or (with `user: None`) of a guest's unclaimed plans.
    async fn latest_plan(&self, user: Option<Uuid>, guest: Option<Uuid>) -> StoreResult<Option<StoredPlan>>;
    /// Plans owned like [`Store::latest_plan`], newest `updated_at` first (ties: id
    /// descending), strictly after `before`, at most `limit`.
    async fn list_plans(&self, user: Option<Uuid>, guest: Option<Uuid>, limit: u32, before: Option<&PlanCursor>) -> StoreResult<Vec<PlanSummary>>;
    /// Delete a plan if owned like [`Store::latest_plan`]; its usage rows stay
    /// (they still count) with `plan_id` cleared. `true` when deleted.
    async fn delete_plan(&self, id: &str, user: Option<Uuid>, guest: Option<Uuid>) -> StoreResult<bool>;

    /// A member's saved dishes, newest `saved_at` first (ties: recipe id descending).
    async fn saved_recipes(&self, user: Uuid, limit: u32) -> StoreResult<Vec<SavedRecipe>>;
    /// Upsert by `recipe_id` (replacing the recipe and `saved_at`), in order.
    /// New ids that would take the member past `cap` saved dishes are left
    /// out. Returns how many were stored. Serialised per user.
    async fn save_recipes(&self, user: Uuid, items: &[SavedRecipe], cap: u32) -> StoreResult<u32>;
    /// `true` when it was saved.
    async fn delete_saved(&self, user: Uuid, recipe_id: &str) -> StoreResult<bool>;
    async fn count_saved(&self, user: Uuid) -> StoreResult<u32>;

    async fn record_event(&self, event: NewEvent) -> StoreResult<()>;
    async fn add_feedback(&self, f: NewFeedback) -> StoreResult<i64>;
    /// Newest first, ids below `before`.
    async fn feedback(&self, limit: u32, before: Option<i64>) -> StoreResult<Vec<FeedbackItem>>;

    /// Admin metrics for the last `days` IST days up to `now`.
    async fn summary(&self, days: u32, now: DateTime<Utc>) -> StoreResult<AdminSummary>;

    /// Apply the retention periods ([`retention_cutoffs`]): delete guests
    /// not linked to a user and last seen before the guest cutoff, with their
    /// unclaimed plans and their usage; delete events, done usage rows and
    /// feedback older than the event cutoff. Saved dishes live as long as the account.
    async fn purge_expired(&self, now: DateTime<Utc>) -> StoreResult<PurgeCounts>;
}

/// `PgStore` when `DATABASE_URL` is set; `MemoryStore` otherwise, unless
/// `BITEWISE_REQUIRE_DATABASE=1`.
pub async fn from_env() -> Result<std::sync::Arc<dyn Store>, String> {
    let url = std::env::var("DATABASE_URL").ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let required = std::env::var("BITEWISE_REQUIRE_DATABASE").is_ok_and(|v| matches!(v.trim(), "1" | "true" | "yes"));
    match url {
        Some(url) => {
            let store = PgStore::connect(&url).await.map_err(|e| format!("could not open the database: {e}"))?;
            tracing::info!("storage: postgres");
            Ok(std::sync::Arc::new(store))
        }
        None if required => Err("BITEWISE_REQUIRE_DATABASE is set but DATABASE_URL is not".into()),
        None => {
            tracing::warn!("storage: in-memory (DATABASE_URL not set); accounts, plans and usage are lost on restart");
            Ok(std::sync::Arc::new(MemoryStore::default()))
        }
    }
}
