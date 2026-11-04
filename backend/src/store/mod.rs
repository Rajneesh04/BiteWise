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
use crate::recipes::model::{Preferences, WeekPlan};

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

    async fn record_event(&self, event: NewEvent) -> StoreResult<()>;
    async fn add_feedback(&self, f: NewFeedback) -> StoreResult<i64>;
    /// Newest first, ids below `before`.
    async fn feedback(&self, limit: u32, before: Option<i64>) -> StoreResult<Vec<FeedbackItem>>;

    /// Admin metrics for the last `days` IST days up to `now`.
    async fn summary(&self, days: u32, now: DateTime<Utc>) -> StoreResult<AdminSummary>;

    /// Apply the retention periods ([`retention_cutoffs`]): delete guests
    /// not linked to a user and last seen before the guest cutoff, with their
    /// unclaimed plans and their usage; delete events, done usage rows and
    /// feedback older than the event cutoff.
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
