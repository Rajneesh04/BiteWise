//! In-process store for development, tests and e2e. One mutex guards
//! everything, which also serialises quota reservations.

use std::collections::HashMap;
use std::sync::Mutex;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use uuid::Uuid;

use super::{
    pending_cutoff, retention_cutoffs, summary, AdminSummary, FeedbackItem, NewEvent, NewFeedback, PurgeCounts, ReserveError, ReserveSpec, Store,
    StoreResult, StoredPlan, UserClaims,
};
use crate::entitlements::QuotaKind;

#[derive(Debug, Clone)]
struct UserRow {
    id: Uuid,
    sub: String,
    email: String,
}

#[derive(Debug, Clone)]
struct UsageRow {
    id: i64,
    subject: String,
    kind: QuotaKind,
    done: bool,
    created_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
struct GuestRow {
    user: Option<Uuid>,
    last_seen: DateTime<Utc>,
}

#[derive(Default)]
struct Inner {
    users: Vec<UserRow>,
    guests: HashMap<Uuid, GuestRow>,
    plans: HashMap<String, StoredPlan>,
    usage: Vec<UsageRow>,
    next_usage: i64,
    events: Vec<NewEvent>,
    feedback: Vec<(i64, NewFeedback)>,
}

#[derive(Default)]
pub struct MemoryStore {
    inner: Mutex<Inner>,
}

impl MemoryStore {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Recorded events, oldest first (tests).
    pub fn events(&self) -> Vec<NewEvent> {
        self.lock().events.clone()
    }
}

fn counted(rows: &[UsageRow], subject: &str, kind: QuotaKind, since: Option<DateTime<Utc>>, now: DateTime<Utc>) -> (u32, Option<DateTime<Utc>>) {
    let cutoff = pending_cutoff(now);
    let mut n = 0;
    let mut oldest: Option<DateTime<Utc>> = None;
    for r in
        rows.iter().filter(|r| r.subject == subject && r.kind == kind && since.is_none_or(|s| r.created_at >= s) && (r.done || r.created_at > cutoff))
    {
        n += 1;
        oldest = Some(oldest.map_or(r.created_at, |o| o.min(r.created_at)));
    }
    (n, oldest)
}

#[async_trait]
impl Store for MemoryStore {
    async fn upsert_guest(&self, id: Uuid, now: DateTime<Utc>) -> StoreResult<bool> {
        let mut g = self.lock();
        if let Some(row) = g.guests.get_mut(&id) {
            row.last_seen = now;
            return Ok(false);
        }
        g.guests.insert(id, GuestRow { user: None, last_seen: now });
        Ok(true)
    }

    async fn upsert_user(&self, c: &UserClaims, _now: DateTime<Utc>) -> StoreResult<(Uuid, bool)> {
        let mut g = self.lock();
        if let Some(u) = g.users.iter_mut().find(|u| u.sub == c.sub) {
            u.email = c.email.clone();
            return Ok((u.id, false));
        }
        let id = Uuid::new_v4();
        g.users.push(UserRow { id, sub: c.sub.clone(), email: c.email.clone() });
        Ok((id, true))
    }

    async fn link_guest(&self, guest: Uuid, user: Uuid, now: DateTime<Utc>) -> StoreResult<u64> {
        let mut g = self.lock();
        g.guests.insert(guest, GuestRow { user: Some(user), last_seen: now });
        let mut moved = 0;
        for p in g.plans.values_mut() {
            if p.owner_guest == Some(guest) && p.owner_user.is_none() {
                p.owner_user = Some(user);
                p.updated_at = now;
                moved += 1;
            }
        }
        Ok(moved)
    }

    async fn reserve(&self, specs: &[ReserveSpec], now: DateTime<Utc>) -> Result<Vec<i64>, ReserveError> {
        let mut g = self.lock();
        for (index, s) in specs.iter().enumerate() {
            if let Some(limit) = s.limit {
                let (used, oldest) = counted(&g.usage, &s.subject, s.kind, s.since, now);
                if used >= limit {
                    return Err(ReserveError::Exceeded { index, used, oldest });
                }
            }
        }
        let mut ids = Vec::new();
        for s in specs {
            g.next_usage += 1;
            let id = g.next_usage;
            g.usage.push(UsageRow { id, subject: s.subject.clone(), kind: s.kind, done: false, created_at: now });
            ids.push(id);
        }
        Ok(ids)
    }

    async fn complete(&self, ids: &[i64], _plan_id: Option<&str>) -> StoreResult<()> {
        let mut g = self.lock();
        for r in g.usage.iter_mut().filter(|r| ids.contains(&r.id)) {
            r.done = true;
        }
        Ok(())
    }

    async fn release(&self, ids: &[i64]) -> StoreResult<()> {
        self.lock().usage.retain(|r| !ids.contains(&r.id));
        Ok(())
    }

    async fn usage(
        &self,
        subject: &str,
        kind: QuotaKind,
        since: Option<DateTime<Utc>>,
        now: DateTime<Utc>,
    ) -> StoreResult<(u32, Option<DateTime<Utc>>)> {
        Ok(counted(&self.lock().usage, subject, kind, since, now))
    }

    async fn save_plan(&self, plan: &StoredPlan) -> StoreResult<()> {
        self.lock().plans.insert(plan.id.clone(), plan.clone());
        Ok(())
    }

    async fn plan(&self, id: &str) -> StoreResult<Option<StoredPlan>> {
        Ok(self.lock().plans.get(id).cloned())
    }

    async fn latest_plan(&self, user: Option<Uuid>, guest: Option<Uuid>) -> StoreResult<Option<StoredPlan>> {
        let g = self.lock();
        let owned = |p: &&StoredPlan| match (user, guest) {
            (Some(u), _) => p.owner_user == Some(u),
            (None, Some(gid)) => p.owner_user.is_none() && p.owner_guest == Some(gid),
            (None, None) => false,
        };
        Ok(g.plans.values().filter(owned).max_by_key(|p| (p.created_at, p.id.clone())).cloned())
    }

    async fn record_event(&self, event: NewEvent) -> StoreResult<()> {
        self.lock().events.push(event);
        Ok(())
    }

    async fn add_feedback(&self, f: NewFeedback) -> StoreResult<i64> {
        let mut g = self.lock();
        // Ids keep growing after purges.
        let id = g.feedback.last().map_or(0, |(id, _)| *id) + 1;
        g.feedback.push((id, f));
        Ok(id)
    }

    async fn feedback(&self, limit: u32, before: Option<i64>) -> StoreResult<Vec<FeedbackItem>> {
        let g = self.lock();
        Ok(g.feedback
            .iter()
            .rev()
            .filter(|(id, _)| before.is_none_or(|b| *id < b))
            .take(limit as usize)
            .map(|(id, f)| {
                let email = f.user_id.and_then(|u| g.users.iter().find(|x| x.id == u)).map(|u| u.email.clone());
                FeedbackItem {
                    id: *id,
                    ts: f.ts,
                    rating: f.rating,
                    category: f.category.clone(),
                    message: f.message.clone(),
                    contact: f.contact.clone(),
                    page: f.page.clone(),
                    plan_id: f.plan_id.clone(),
                    who: if f.user_id.is_some() { "member" } else { "guest" },
                    email,
                }
            })
            .collect())
    }

    async fn summary(&self, days: u32, now: DateTime<Utc>) -> StoreResult<AdminSummary> {
        Ok(summary::compute(&self.lock().events, days, now))
    }

    async fn purge_expired(&self, now: DateTime<Utc>) -> StoreResult<PurgeCounts> {
        let (guest_cutoff, event_cutoff) = retention_cutoffs(now);
        let mut g = self.lock();
        let mut c = PurgeCounts::default();
        let expired: Vec<Uuid> = g.guests.iter().filter(|(_, r)| r.user.is_none() && r.last_seen < guest_cutoff).map(|(id, _)| *id).collect();
        for id in &expired {
            g.guests.remove(id);
        }
        let before = g.plans.len();
        g.plans.retain(|_, p| !(p.owner_user.is_none() && p.owner_guest.is_some_and(|o| expired.contains(&o))));
        c.plans = (before - g.plans.len()) as u64;
        for p in g.plans.values_mut() {
            if p.owner_guest.is_some_and(|o| expired.contains(&o)) {
                p.owner_guest = None;
            }
        }
        let subjects: std::collections::HashSet<String> = expired.iter().map(|id| format!("guest:{id}")).collect();
        let before = g.usage.len();
        g.usage.retain(|r| !subjects.contains(&r.subject) && !(r.done && r.created_at < event_cutoff));
        c.usage = (before - g.usage.len()) as u64;
        let before = g.events.len();
        g.events.retain(|e| e.ts >= event_cutoff);
        c.events = (before - g.events.len()) as u64;
        let before = g.feedback.len();
        g.feedback.retain(|(_, f)| f.ts >= event_cutoff);
        c.feedback = (before - g.feedback.len()) as u64;
        c.guests = expired.len() as u64;
        Ok(c)
    }
}
