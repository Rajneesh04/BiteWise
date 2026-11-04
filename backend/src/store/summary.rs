//! Admin metrics (`GET /api/admin/summary`). Both stores produce the same
//! [`AdminSummary`]: Postgres with SQL aggregates, the memory store with
//! [`compute`]. Definitions (shared):
//!
//! - A person is `guest_id`, else `user_id` (members' requests also carry
//!   their guest cookie, so a guest who signs up stays one person).
//! - Dates are Asia/Kolkata calendar days; the window is the last `days`
//!   IST days up to now.
//! - `weeks_member` counts members and admins.

use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{DateTime, Duration, Utc};
use serde::Serialize;
use uuid::Uuid;

use super::NewEvent;
use crate::entitlements::{ist_date, ist_day_start, QuotaKind};

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Totals {
    pub visitors: u64,
    pub guests: u64,
    pub members: u64,
    pub weeks: u64,
    pub meal_swaps: u64,
    pub dishes: u64,
    pub feedback: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Daily {
    pub date: String,
    pub visitors: u64,
    pub new_guests: u64,
    pub sign_ups: u64,
    pub active_members: u64,
    pub weeks_guest: u64,
    pub weeks_member: u64,
    pub meal_swaps: u64,
    pub dishes: u64,
    pub quota_hits: u64,
    pub paywall_views: u64,
    pub feedback: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Funnel {
    pub visited: u64,
    pub first_week: u64,
    pub hit_guest_limit: u64,
    pub signed_up: u64,
    pub second_week: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Retention {
    pub signups: u64,
    pub returned_d1: u64,
    pub returned_d7: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct PayInterest {
    pub yes: u64,
    pub no: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AdminSummary {
    pub generated_at: DateTime<Utc>,
    pub days: u32,
    pub totals: Totals,
    pub daily: Vec<Daily>,
    pub funnel: Funnel,
    pub retention: Retention,
    pub pay_interest: PayInterest,
    pub quota_hits_by_kind: BTreeMap<String, u64>,
    pub events_by_name: BTreeMap<String, u64>,
}

/// UTC start of the window: 00:00 IST, `days - 1` days before today.
pub fn window_start(days: u32, now: DateTime<Utc>) -> DateTime<Utc> {
    ist_day_start(now) - Duration::days(days.max(1) as i64 - 1)
}

/// An empty summary with every date of the window and every quota kind.
pub fn empty(days: u32, now: DateTime<Utc>) -> AdminSummary {
    let start = window_start(days, now);
    let daily =
        (0..days.max(1)).map(|i| Daily { date: ist_date(start + Duration::days(i as i64) + Duration::hours(1)), ..Default::default() }).collect();
    AdminSummary {
        generated_at: now,
        days,
        totals: Totals::default(),
        daily,
        funnel: Funnel::default(),
        retention: Retention::default(),
        pay_interest: PayInterest::default(),
        quota_hits_by_kind: QuotaKind::ALL.iter().map(|k| (k.as_str().to_string(), 0)).collect(),
        events_by_name: BTreeMap::new(),
    }
}

fn prop<'a>(e: &'a NewEvent, key: &str) -> Option<&'a str> {
    e.props.get(key).and_then(|v| v.as_str())
}

fn person(e: &NewEvent) -> Option<Uuid> {
    e.guest_id.or(e.user_id)
}

/// The memory store's implementation over raw events.
pub fn compute(events: &[NewEvent], days: u32, now: DateTime<Utc>) -> AdminSummary {
    let mut out = empty(days, now);
    let start = window_start(days, now);
    let window: Vec<&NewEvent> = events.iter().filter(|e| e.ts >= start && e.ts <= now).collect();
    let index: HashMap<String, usize> = out.daily.iter().enumerate().map(|(i, d)| (d.date.clone(), i)).collect();

    let mut day_visitors: Vec<HashSet<Uuid>> = vec![HashSet::new(); out.daily.len()];
    let mut day_members: Vec<HashSet<Uuid>> = vec![HashSet::new(); out.daily.len()];
    let (mut visitors, mut guests, mut members) = (HashSet::new(), HashSet::new(), HashSet::new());
    let (mut visited, mut first_week, mut hit_limit, mut signed_up) = (HashSet::new(), HashSet::new(), HashSet::new(), HashSet::new());
    let mut signup_at: HashMap<Uuid, DateTime<Utc>> = HashMap::new();

    for e in &window {
        let Some(&di) = index.get(&ist_date(e.ts)) else { continue };
        let d = &mut out.daily[di];
        *out.events_by_name.entry(e.name.clone()).or_default() += 1;
        if let Some(p) = person(e) {
            day_visitors[di].insert(p);
            visitors.insert(p);
        }
        if let Some(u) = e.user_id {
            day_members[di].insert(u);
            members.insert(u);
        } else if let Some(g) = e.guest_id {
            guests.insert(g);
        }
        let tier = prop(e, "tier");
        match e.name.as_str() {
            "guest_first_seen" => d.new_guests += 1,
            "sign_up" => {
                d.sign_ups += 1;
                if let Some(u) = e.user_id {
                    signed_up.insert(u);
                    signup_at.entry(u).and_modify(|t| *t = (*t).min(e.ts)).or_insert(e.ts);
                }
            }
            "week_generated" => {
                if tier == Some("guest") {
                    d.weeks_guest += 1;
                } else {
                    d.weeks_member += 1;
                }
                out.totals.weeks += 1;
                if let Some(p) = person(e) {
                    first_week.insert(p);
                }
            }
            "meal_swap" => {
                d.meal_swaps += 1;
                out.totals.meal_swaps += 1;
            }
            "dish_generated" => {
                d.dishes += 1;
                out.totals.dishes += 1;
            }
            "quota_hit" => {
                d.quota_hits += 1;
                if let Some(k) = prop(e, "kind") {
                    *out.quota_hits_by_kind.entry(k.to_string()).or_default() += 1;
                }
            }
            "paywall_view" => d.paywall_views += 1,
            "feedback" => {
                d.feedback += 1;
                out.totals.feedback += 1;
            }
            "page_view" => {
                if let Some(p) = person(e) {
                    visited.insert(p);
                }
            }
            "pay_interest" => match prop(e, "answer") {
                Some("yes") => out.pay_interest.yes += 1,
                Some("no") => out.pay_interest.no += 1,
                _ => {}
            },
            _ => {}
        }
        if matches!(e.name.as_str(), "quota_hit" | "feature_locked")
            && tier == Some("guest")
            && let Some(p) = person(e)
        {
            hit_limit.insert(p);
        }
    }
    for (i, d) in out.daily.iter_mut().enumerate() {
        d.visitors = day_visitors[i].len() as u64;
        d.active_members = day_members[i].len() as u64;
    }
    out.totals.visitors = visitors.len() as u64;
    out.totals.guests = guests.len() as u64;
    out.totals.members = members.len() as u64;

    let second_week: HashSet<Uuid> = window
        .iter()
        .filter(|e| e.name == "week_generated")
        .filter_map(|e| e.user_id.filter(|u| signup_at.get(u).is_some_and(|t| e.ts > *t)))
        .collect();
    out.funnel = Funnel {
        visited: visited.len() as u64,
        first_week: first_week.len() as u64,
        hit_guest_limit: hit_limit.len() as u64,
        signed_up: signed_up.len() as u64,
        second_week: second_week.len() as u64,
    };
    // Retention looks at every later event, including after the window.
    let returned =
        |delta: Duration| signup_at.iter().filter(|(u, t)| events.iter().any(|e| e.user_id == Some(**u) && e.ts >= **t + delta)).count() as u64;
    out.retention = Retention { signups: signup_at.len() as u64, returned_d1: returned(Duration::days(1)), returned_d7: returned(Duration::days(7)) };
    out
}
