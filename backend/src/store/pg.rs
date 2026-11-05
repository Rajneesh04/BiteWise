//! Postgres store. Runtime-checked queries only (`sqlx::query` + `bind`), so
//! building needs no database; the schema comes from `backend/migrations`.

use std::str::FromStr;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use super::{
    pending_cutoff, plan_preview, retention_cutoffs, summary, AdminSummary, FeedbackItem, NewEvent, NewFeedback, PlanBody, PlanCursor, PlanSummary,
    PurgeCounts, ReserveError, ReserveSpec, SavedRecipe, Store, StoreError, StoreResult, StoredPlan, UserClaims,
};
use crate::entitlements::QuotaKind;
use crate::recipes::model::MealSlot;

pub struct PgStore {
    pool: PgPool,
}

const POOL_SIZE: u32 = 5;

impl PgStore {
    /// Connect, run migrations and drop abandoned reservations.
    pub async fn connect(url: &str) -> StoreResult<Self> {
        let opts = PgConnectOptions::from_str(url)?;
        Self::connect_with(opts).await
    }

    pub async fn connect_with(opts: PgConnectOptions) -> StoreResult<Self> {
        let pool = PgPoolOptions::new().max_connections(POOL_SIZE).acquire_timeout(std::time::Duration::from_secs(10)).connect_with(opts).await?;
        sqlx::migrate!().run(&pool).await?;
        sqlx::query("DELETE FROM usage WHERE state = 'pending' AND created_at < $1").bind(pending_cutoff(Utc::now())).execute(&pool).await?;
        Ok(Self { pool })
    }

    /// Create an empty database next to `url`'s and connect to it (tests).
    #[doc(hidden)]
    pub async fn fresh_database(url: &str) -> StoreResult<Self> {
        let base = PgConnectOptions::from_str(url)?;
        let name = format!("bw_test_{}", Uuid::new_v4().simple());
        let admin = PgPoolOptions::new().max_connections(1).connect_with(base.clone()).await?;
        sqlx::query(sqlx::AssertSqlSafe(format!("CREATE DATABASE {name}"))).execute(&admin).await?;
        admin.close().await;
        Self::connect_with(base.database(&name)).await
    }

    pub fn pool(&self) -> &PgPool {
        &self.pool
    }
}

fn plan_from_row(row: &sqlx::postgres::PgRow) -> StoreResult<StoredPlan> {
    let body: serde_json::Value = row.try_get("body")?;
    let body: PlanBody = serde_json::from_value(body)?;
    Ok(StoredPlan {
        id: row.try_get("id")?,
        owner_user: row.try_get("owner_user")?,
        owner_guest: row.try_get("owner_guest")?,
        body,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

/// `($n, $n+1)`: the ownership filter shared by plan lookups (members: their plans; guests: their unclaimed plans).
const OWNED: &str =
    "(($1::uuid IS NOT NULL AND owner_user = $1) OR ($1::uuid IS NULL AND $2::uuid IS NOT NULL AND owner_guest = $2 AND owner_user IS NULL))";

fn summary_from_row(row: &sqlx::postgres::PgRow) -> StoreResult<PlanSummary> {
    let slots: Option<serde_json::Value> = row.try_get("slots")?;
    let meal_slots: Vec<MealSlot> = slots.map(serde_json::from_value).transpose()?.unwrap_or_default();
    let meals: Option<serde_json::Value> = row.try_get("meals0")?;
    let day0: Vec<(MealSlot, String)> = meals
        .as_ref()
        .and_then(|m| m.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|m| {
                    let slot: MealSlot = serde_json::from_value(m.get("slot")?.clone()).ok()?;
                    Some((slot, m.get("recipe")?.get("name")?.as_str()?.to_string()))
                })
                .collect()
        })
        .unwrap_or_default();
    let days: Option<i32> = row.try_get("days")?;
    Ok(PlanSummary {
        id: row.try_get("id")?,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
        meal_slots,
        days: days.unwrap_or(0).max(0) as usize,
        preview: plan_preview(day0),
        request: row.try_get("request")?,
    })
}

fn saved_from_row(row: &sqlx::postgres::PgRow) -> StoreResult<SavedRecipe> {
    Ok(SavedRecipe { recipe_id: row.try_get("recipe_id")?, recipe: row.try_get("recipe")?, saved_at: row.try_get("saved_at")? })
}

const COUNT_USAGE: &str = "SELECT count(*) AS n, min(created_at) AS oldest FROM usage \
     WHERE subject = $1 AND kind = $2 AND ($3::timestamptz IS NULL OR created_at >= $3) \
     AND (state = 'done' OR created_at > $4)";

fn n(row: &sqlx::postgres::PgRow, col: &str) -> StoreResult<u64> {
    let v: i64 = row.try_get(col)?;
    Ok(v.max(0) as u64)
}

/// Window events with the IST date, person and tier, as a CTE prefix.
macro_rules! window_cte {
    () => {
        "WITH w AS (SELECT name, ts, user_id, guest_id, coalesce(guest_id, user_id) AS person, props, \
     props->>'tier' AS tier, \
     to_char(((ts AT TIME ZONE 'UTC') + interval '330 minutes')::date, 'YYYY-MM-DD') AS d \
     FROM events WHERE ts >= $1 AND ts <= $2) "
    };
}

#[async_trait]
impl Store for PgStore {
    async fn upsert_guest(&self, id: Uuid, now: DateTime<Utc>) -> StoreResult<bool> {
        let row = sqlx::query(
            "INSERT INTO guests (id, created_at, last_seen_at) VALUES ($1, $2, $2) \
             ON CONFLICT (id) DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at RETURNING (xmax = 0) AS created",
        )
        .bind(id)
        .bind(now)
        .fetch_one(&self.pool)
        .await?;
        Ok(row.try_get("created")?)
    }

    async fn upsert_user(&self, c: &UserClaims, now: DateTime<Utc>) -> StoreResult<(Uuid, bool)> {
        let row = sqlx::query(
            "INSERT INTO users (id, google_sub, email, name, picture, created_at, last_seen_at) VALUES ($1, $2, $3, $4, $5, $6, $6) \
             ON CONFLICT (google_sub) DO UPDATE SET email = EXCLUDED.email, name = EXCLUDED.name, picture = EXCLUDED.picture, \
             last_seen_at = EXCLUDED.last_seen_at RETURNING id, (xmax = 0) AS created",
        )
        .bind(Uuid::new_v4())
        .bind(&c.sub)
        .bind(&c.email)
        .bind(&c.name)
        .bind(&c.picture)
        .bind(now)
        .fetch_one(&self.pool)
        .await?;
        Ok((row.try_get("id")?, row.try_get("created")?))
    }

    async fn link_guest(&self, guest: Uuid, user: Uuid, now: DateTime<Utc>) -> StoreResult<u64> {
        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "INSERT INTO guests (id, created_at, last_seen_at, user_id) VALUES ($1, $3, $3, $2) \
             ON CONFLICT (id) DO UPDATE SET user_id = EXCLUDED.user_id, last_seen_at = EXCLUDED.last_seen_at",
        )
        .bind(guest)
        .bind(user)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        let moved = sqlx::query("UPDATE plans SET owner_user = $2, updated_at = $3 WHERE owner_guest = $1 AND owner_user IS NULL")
            .bind(guest)
            .bind(user)
            .bind(now)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        tx.commit().await?;
        Ok(moved)
    }

    async fn reserve(&self, specs: &[ReserveSpec], now: DateTime<Utc>) -> Result<Vec<i64>, ReserveError> {
        let mut tx = self.pool.begin().await?;
        // Lock subjects in a fixed order so concurrent multi-subject reservations can't deadlock.
        let mut subjects: Vec<&str> = specs.iter().map(|s| s.subject.as_str()).collect();
        subjects.sort_unstable();
        subjects.dedup();
        for s in subjects {
            sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))").bind(s).execute(&mut *tx).await?;
        }
        for (index, s) in specs.iter().enumerate() {
            let Some(limit) = s.limit else { continue };
            let row =
                sqlx::query(COUNT_USAGE).bind(&s.subject).bind(s.kind.as_str()).bind(s.since).bind(pending_cutoff(now)).fetch_one(&mut *tx).await?;
            let used: i64 = row.try_get("n")?;
            if used >= limit as i64 {
                let oldest: Option<DateTime<Utc>> = row.try_get("oldest")?;
                tx.rollback().await?;
                return Err(ReserveError::Exceeded { index, used: used as u32, oldest });
            }
        }
        let mut ids = Vec::with_capacity(specs.len());
        for s in specs {
            let id: i64 = sqlx::query("INSERT INTO usage (subject, kind, state, created_at) VALUES ($1, $2, 'pending', $3) RETURNING id")
                .bind(&s.subject)
                .bind(s.kind.as_str())
                .bind(now)
                .fetch_one(&mut *tx)
                .await?
                .try_get("id")?;
            ids.push(id);
        }
        tx.commit().await?;
        Ok(ids)
    }

    async fn complete(&self, ids: &[i64], plan_id: Option<&str>) -> StoreResult<()> {
        sqlx::query("UPDATE usage SET state = 'done', plan_id = coalesce($2, plan_id) WHERE id = ANY($1)")
            .bind(ids)
            .bind(plan_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn release(&self, ids: &[i64]) -> StoreResult<()> {
        sqlx::query("DELETE FROM usage WHERE id = ANY($1)").bind(ids).execute(&self.pool).await?;
        Ok(())
    }

    async fn usage(
        &self,
        subject: &str,
        kind: QuotaKind,
        since: Option<DateTime<Utc>>,
        now: DateTime<Utc>,
    ) -> StoreResult<(u32, Option<DateTime<Utc>>)> {
        let row = sqlx::query(COUNT_USAGE).bind(subject).bind(kind.as_str()).bind(since).bind(pending_cutoff(now)).fetch_one(&self.pool).await?;
        let used: i64 = row.try_get("n")?;
        Ok((used.max(0) as u32, row.try_get("oldest")?))
    }

    async fn save_plan(&self, p: &StoredPlan) -> StoreResult<()> {
        let body = serde_json::to_value(&p.body)?;
        sqlx::query(
            "INSERT INTO plans (id, owner_user, owner_guest, body, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6) \
             ON CONFLICT (id) DO UPDATE SET owner_user = EXCLUDED.owner_user, owner_guest = EXCLUDED.owner_guest, \
             body = EXCLUDED.body, updated_at = EXCLUDED.updated_at",
        )
        .bind(&p.id)
        .bind(p.owner_user)
        .bind(p.owner_guest)
        .bind(body)
        .bind(p.created_at)
        .bind(p.updated_at)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn plan(&self, id: &str) -> StoreResult<Option<StoredPlan>> {
        let row = sqlx::query("SELECT id, owner_user, owner_guest, body, created_at, updated_at FROM plans WHERE id = $1")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?;
        row.as_ref().map(plan_from_row).transpose()
    }

    async fn latest_plan(&self, user: Option<Uuid>, guest: Option<Uuid>) -> StoreResult<Option<StoredPlan>> {
        let row = match (user, guest) {
            (Some(u), _) => {
                sqlx::query("SELECT id, owner_user, owner_guest, body, created_at, updated_at FROM plans WHERE owner_user = $1 ORDER BY created_at DESC, id DESC LIMIT 1")
                    .bind(u)
                    .fetch_optional(&self.pool)
                    .await?
            }
            (None, Some(g)) => {
                sqlx::query(
                    "SELECT id, owner_user, owner_guest, body, created_at, updated_at FROM plans WHERE owner_guest = $1 AND owner_user IS NULL \
                     ORDER BY created_at DESC, id DESC LIMIT 1",
                )
                .bind(g)
                .fetch_optional(&self.pool)
                .await?
            }
            (None, None) => None,
        };
        row.as_ref().map(plan_from_row).transpose()
    }

    async fn list_plans(&self, user: Option<Uuid>, guest: Option<Uuid>, limit: u32, before: Option<&PlanCursor>) -> StoreResult<Vec<PlanSummary>> {
        if user.is_none() && guest.is_none() {
            return Ok(Vec::new());
        }
        let sql = format!(
            "SELECT id, created_at, updated_at, body->'plan'->'meal_slots' AS slots, \
             jsonb_array_length(CASE WHEN jsonb_typeof(body->'plan'->'days') = 'array' THEN body->'plan'->'days' ELSE '[]'::jsonb END) AS days, \
             body->'plan'->'days'->0->'meals' AS meals0, body->>'request' AS request \
             FROM plans WHERE {OWNED} AND ($3::timestamptz IS NULL OR (updated_at, id) < ($3, $4)) \
             ORDER BY updated_at DESC, id DESC LIMIT $5"
        );
        let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
            .bind(user)
            .bind(guest)
            .bind(before.map(PlanCursor::updated_at))
            .bind(before.map(|c| c.id.clone()))
            .bind(limit as i64)
            .fetch_all(&self.pool)
            .await?;
        rows.iter().map(summary_from_row).collect()
    }

    async fn delete_plan(&self, id: &str, user: Option<Uuid>, guest: Option<Uuid>) -> StoreResult<bool> {
        if user.is_none() && guest.is_none() {
            return Ok(false);
        }
        let mut tx = self.pool.begin().await?;
        let deleted = sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM plans WHERE {OWNED} AND id = $3")))
            .bind(user)
            .bind(guest)
            .bind(id)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        if deleted > 0 {
            sqlx::query("UPDATE usage SET plan_id = NULL WHERE plan_id = $1").bind(id).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        Ok(deleted > 0)
    }

    async fn saved_recipes(&self, user: Uuid, limit: u32) -> StoreResult<Vec<SavedRecipe>> {
        let rows =
            sqlx::query("SELECT recipe_id, recipe, saved_at FROM saved_recipes WHERE user_id = $1 ORDER BY saved_at DESC, recipe_id DESC LIMIT $2")
                .bind(user)
                .bind(limit as i64)
                .fetch_all(&self.pool)
                .await?;
        rows.iter().map(saved_from_row).collect()
    }

    async fn save_recipes(&self, user: Uuid, items: &[SavedRecipe], cap: u32) -> StoreResult<u32> {
        if items.is_empty() {
            return Ok(0);
        }
        let mut tx = self.pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))").bind(format!("saved:{user}")).execute(&mut *tx).await?;
        let mut have: std::collections::HashSet<String> = sqlx::query("SELECT recipe_id FROM saved_recipes WHERE user_id = $1")
            .bind(user)
            .fetch_all(&mut *tx)
            .await?
            .iter()
            .map(|r| r.try_get("recipe_id"))
            .collect::<Result<_, _>>()?;
        let mut stored = 0;
        for it in items {
            if !have.contains(&it.recipe_id) && have.len() >= cap as usize {
                continue;
            }
            sqlx::query(
                "INSERT INTO saved_recipes (user_id, recipe_id, recipe, saved_at) VALUES ($1, $2, $3, $4) \
                 ON CONFLICT (user_id, recipe_id) DO UPDATE SET recipe = EXCLUDED.recipe, saved_at = EXCLUDED.saved_at",
            )
            .bind(user)
            .bind(&it.recipe_id)
            .bind(&it.recipe)
            .bind(it.saved_at)
            .execute(&mut *tx)
            .await?;
            have.insert(it.recipe_id.clone());
            stored += 1;
        }
        tx.commit().await?;
        Ok(stored)
    }

    async fn delete_saved(&self, user: Uuid, recipe_id: &str) -> StoreResult<bool> {
        let n = sqlx::query("DELETE FROM saved_recipes WHERE user_id = $1 AND recipe_id = $2")
            .bind(user)
            .bind(recipe_id)
            .execute(&self.pool)
            .await?
            .rows_affected();
        Ok(n > 0)
    }

    async fn count_saved(&self, user: Uuid) -> StoreResult<u32> {
        let n: i64 =
            sqlx::query("SELECT count(*) AS n FROM saved_recipes WHERE user_id = $1").bind(user).fetch_one(&self.pool).await?.try_get("n")?;
        Ok(n.max(0) as u32)
    }

    async fn record_event(&self, e: NewEvent) -> StoreResult<()> {
        sqlx::query("INSERT INTO events (ts, name, user_id, guest_id, props) VALUES ($1, $2, $3, $4, $5)")
            .bind(e.ts)
            .bind(&e.name)
            .bind(e.user_id)
            .bind(e.guest_id)
            .bind(&e.props)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn add_feedback(&self, f: NewFeedback) -> StoreResult<i64> {
        let row = sqlx::query(
            "INSERT INTO feedback (ts, user_id, guest_id, rating, category, message, contact, page, plan_id) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id",
        )
        .bind(f.ts)
        .bind(f.user_id)
        .bind(f.guest_id)
        .bind(f.rating)
        .bind(&f.category)
        .bind(&f.message)
        .bind(&f.contact)
        .bind(&f.page)
        .bind(&f.plan_id)
        .fetch_one(&self.pool)
        .await?;
        Ok(row.try_get("id")?)
    }

    async fn feedback(&self, limit: u32, before: Option<i64>) -> StoreResult<Vec<FeedbackItem>> {
        let rows = sqlx::query(
            "SELECT f.id, f.ts, f.rating, f.category, f.message, f.contact, f.page, f.plan_id, f.user_id, u.email \
             FROM feedback f LEFT JOIN users u ON u.id = f.user_id \
             WHERE ($1::bigint IS NULL OR f.id < $1) ORDER BY f.id DESC LIMIT $2",
        )
        .bind(before)
        .bind(limit as i64)
        .fetch_all(&self.pool)
        .await?;
        rows.iter()
            .map(|r| {
                let user: Option<Uuid> = r.try_get("user_id")?;
                Ok(FeedbackItem {
                    id: r.try_get("id")?,
                    ts: r.try_get("ts")?,
                    rating: r.try_get("rating")?,
                    category: r.try_get("category")?,
                    message: r.try_get("message")?,
                    contact: r.try_get("contact")?,
                    page: r.try_get("page")?,
                    plan_id: r.try_get("plan_id")?,
                    who: if user.is_some() { "member" } else { "guest" },
                    email: r.try_get("email")?,
                })
            })
            .collect::<Result<Vec<_>, StoreError>>()
    }

    async fn summary(&self, days: u32, now: DateTime<Utc>) -> StoreResult<AdminSummary> {
        let mut out = summary::empty(days, now);
        let start = summary::window_start(days, now);

        let rows = sqlx::query(DAILY_SQL).bind(start).bind(now).fetch_all(&self.pool).await?;
        for r in &rows {
            let date: String = r.try_get("d")?;
            let Some(d) = out.daily.iter_mut().find(|x| x.date == date) else { continue };
            d.visitors = n(r, "visitors")?;
            d.new_guests = n(r, "new_guests")?;
            d.sign_ups = n(r, "sign_ups")?;
            d.active_members = n(r, "active_members")?;
            d.weeks_guest = n(r, "weeks_guest")?;
            d.weeks_member = n(r, "weeks_member")?;
            d.meal_swaps = n(r, "meal_swaps")?;
            d.dishes = n(r, "dishes")?;
            d.quota_hits = n(r, "quota_hits")?;
            d.paywall_views = n(r, "paywall_views")?;
            d.feedback = n(r, "feedback")?;
        }

        let r = sqlx::query(TOTALS_SQL).bind(start).bind(now).fetch_one(&self.pool).await?;
        out.totals = summary::Totals {
            visitors: n(&r, "visitors")?,
            guests: n(&r, "guests")?,
            members: n(&r, "members")?,
            weeks: n(&r, "weeks")?,
            meal_swaps: n(&r, "meal_swaps")?,
            dishes: n(&r, "dishes")?,
            feedback: n(&r, "feedback")?,
        };

        let r = sqlx::query(FUNNEL_SQL).bind(start).bind(now).fetch_one(&self.pool).await?;
        out.funnel = summary::Funnel {
            visited: n(&r, "visited")?,
            first_week: n(&r, "first_week")?,
            hit_guest_limit: n(&r, "hit_guest_limit")?,
            signed_up: n(&r, "signed_up")?,
            second_week: n(&r, "second_week")?,
        };
        out.retention = summary::Retention { signups: n(&r, "signed_up")?, returned_d1: n(&r, "returned_d1")?, returned_d7: n(&r, "returned_d7")? };

        let rows = sqlx::query(BY_KEY_SQL).bind(start).bind(now).fetch_all(&self.pool).await?;
        for r in &rows {
            let group: String = r.try_get("grp")?;
            let key: String = r.try_get("k")?;
            let count = n(r, "c")?;
            match group.as_str() {
                "name" => {
                    out.events_by_name.insert(key, count);
                }
                "quota" => {
                    out.quota_hits_by_kind.insert(key, count);
                }
                "pay" if key == "yes" => out.pay_interest.yes = count,
                "pay" if key == "no" => out.pay_interest.no = count,
                _ => {}
            }
        }
        Ok(out)
    }

    async fn purge_expired(&self, now: DateTime<Utc>) -> StoreResult<PurgeCounts> {
        let (guest_cutoff, event_cutoff) = retention_cutoffs(now);
        let mut c = PurgeCounts::default();
        let mut tx = self.pool.begin().await?;
        // Row locks make a concurrent visit by one of these guests wait, then re-create it.
        let expired: Vec<Uuid> = sqlx::query("SELECT id FROM guests WHERE user_id IS NULL AND last_seen_at < $1 FOR UPDATE")
            .bind(guest_cutoff)
            .fetch_all(&mut *tx)
            .await?
            .iter()
            .map(|r| r.try_get("id"))
            .collect::<Result<_, _>>()?;
        if !expired.is_empty() {
            // Plans already in an account stay there (the guest FK would cascade).
            sqlx::query("UPDATE plans SET owner_guest = NULL WHERE owner_guest = ANY($1) AND owner_user IS NOT NULL")
                .bind(&expired)
                .execute(&mut *tx)
                .await?;
            c.plans = sqlx::query("DELETE FROM plans WHERE owner_guest = ANY($1)").bind(&expired).execute(&mut *tx).await?.rows_affected();
            let subjects: Vec<String> = expired.iter().map(|id| format!("guest:{id}")).collect();
            c.usage = sqlx::query("DELETE FROM usage WHERE subject = ANY($1)").bind(&subjects).execute(&mut *tx).await?.rows_affected();
            c.guests = sqlx::query("DELETE FROM guests WHERE id = ANY($1)").bind(&expired).execute(&mut *tx).await?.rows_affected();
        }
        c.usage +=
            sqlx::query("DELETE FROM usage WHERE state = 'done' AND created_at < $1").bind(event_cutoff).execute(&mut *tx).await?.rows_affected();
        c.events = sqlx::query("DELETE FROM events WHERE ts < $1").bind(event_cutoff).execute(&mut *tx).await?.rows_affected();
        c.feedback = sqlx::query("DELETE FROM feedback WHERE ts < $1").bind(event_cutoff).execute(&mut *tx).await?.rows_affected();
        tx.commit().await?;
        Ok(c)
    }
}

const DAILY_SQL: &str = concat!(
    window_cte!(),
    "SELECT d, \
     count(DISTINCT person) AS visitors, \
     count(*) FILTER (WHERE name = 'guest_first_seen') AS new_guests, \
     count(*) FILTER (WHERE name = 'sign_up') AS sign_ups, \
     count(DISTINCT user_id) AS active_members, \
     count(*) FILTER (WHERE name = 'week_generated' AND tier = 'guest') AS weeks_guest, \
     count(*) FILTER (WHERE name = 'week_generated' AND tier IS DISTINCT FROM 'guest') AS weeks_member, \
     count(*) FILTER (WHERE name = 'meal_swap') AS meal_swaps, \
     count(*) FILTER (WHERE name = 'dish_generated') AS dishes, \
     count(*) FILTER (WHERE name = 'quota_hit') AS quota_hits, \
     count(*) FILTER (WHERE name = 'paywall_view') AS paywall_views, \
     count(*) FILTER (WHERE name = 'feedback') AS feedback \
     FROM w GROUP BY d"
);

const TOTALS_SQL: &str = "SELECT \
     count(DISTINCT coalesce(guest_id, user_id)) AS visitors, \
     count(DISTINCT guest_id) FILTER (WHERE user_id IS NULL) AS guests, \
     count(DISTINCT user_id) AS members, \
     count(*) FILTER (WHERE name = 'week_generated') AS weeks, \
     count(*) FILTER (WHERE name = 'meal_swap') AS meal_swaps, \
     count(*) FILTER (WHERE name = 'dish_generated') AS dishes, \
     count(*) FILTER (WHERE name = 'feedback') AS feedback \
     FROM events WHERE ts >= $1 AND ts <= $2";

const FUNNEL_SQL: &str = concat!(window_cte!(), ", su AS (SELECT user_id, min(ts) AS t FROM w WHERE name = 'sign_up' AND user_id IS NOT NULL GROUP BY user_id) \
     SELECT \
     (SELECT count(DISTINCT person) FROM w WHERE name = 'page_view') AS visited, \
     (SELECT count(DISTINCT person) FROM w WHERE name = 'week_generated') AS first_week, \
     (SELECT count(DISTINCT person) FROM w WHERE name IN ('quota_hit', 'feature_locked') AND tier = 'guest') AS hit_guest_limit, \
     (SELECT count(*) FROM su) AS signed_up, \
     (SELECT count(DISTINCT w.user_id) FROM w JOIN su ON su.user_id = w.user_id WHERE w.name = 'week_generated' AND w.ts > su.t) AS second_week, \
     (SELECT count(*) FROM su WHERE EXISTS (SELECT 1 FROM events e WHERE e.user_id = su.user_id AND e.ts >= su.t + interval '1 day')) AS returned_d1, \
     (SELECT count(*) FROM su WHERE EXISTS (SELECT 1 FROM events e WHERE e.user_id = su.user_id AND e.ts >= su.t + interval '7 days')) AS returned_d7");

const BY_KEY_SQL: &str = "SELECT 'name' AS grp, name AS k, count(*) AS c FROM events WHERE ts >= $1 AND ts <= $2 GROUP BY name \
     UNION ALL SELECT 'quota', props->>'kind', count(*) FROM events WHERE ts >= $1 AND ts <= $2 AND name = 'quota_hit' AND props->>'kind' IS NOT NULL GROUP BY 2 \
     UNION ALL SELECT 'pay', props->>'answer', count(*) FROM events WHERE ts >= $1 AND ts <= $2 AND name = 'pay_interest' AND props->>'answer' IS NOT NULL GROUP BY 2";
