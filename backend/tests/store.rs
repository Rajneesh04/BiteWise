//! The `Store` contract, run against MemoryStore and (with
//! `BITEWISE_TEST_DATABASE_URL`) PgStore.

mod common;

use std::sync::Arc;

use bitewise_backend::entitlements::QuotaKind;
use bitewise_backend::recipes::model::{NutritionTargets, Preferences, WeekPlan};
use bitewise_backend::store::{
    NewEvent, NewFeedback, PlanBody, PurgeCounts, ReserveError, ReserveSpec, Store, StoredPlan, UserClaims, EVENT_RETENTION_MONTHS,
    GUEST_RETENTION_MONTHS, PENDING_TTL_MINUTES,
};
use chrono::{DateTime, Duration, Utc};
use serde_json::json;
use uuid::Uuid;

use common::stores;

fn claims(sub: &str) -> UserClaims {
    UserClaims { sub: sub.into(), email: format!("{sub}@example.com"), name: Some("N".into()), picture: None }
}

fn spec(subject: &str, limit: Option<u32>) -> ReserveSpec {
    ReserveSpec { subject: subject.into(), kind: QuotaKind::Week, limit, since: None }
}

fn plan(id: &str, user: Option<Uuid>, guest: Option<Uuid>, at: DateTime<Utc>) -> StoredPlan {
    let wp = WeekPlan {
        id: id.into(),
        days: vec![],
        meal_slots: vec![],
        slot_shares: vec![],
        daily_targets: NutritionTargets::default(),
        source: bitewise_backend::recipes::model::GenerationSource {
            mode: bitewise_backend::recipes::model::GenerationMode::Demo,
            provider: "p".into(),
            model: "m".into(),
            prompt_version: None,
        },
        warnings: vec![],
    };
    StoredPlan {
        id: id.into(),
        owner_user: user,
        owner_guest: guest,
        body: PlanBody { plan: wp, preferences: Preferences::default(), request: Some("rajma".into()) },
        created_at: at,
        updated_at: at,
    }
}

/// Postgres keeps microseconds; compare at that precision.
fn now() -> DateTime<Utc> {
    DateTime::from_timestamp_micros(Utc::now().timestamp_micros()).unwrap()
}

#[tokio::test]
async fn guests_and_users_upsert_once() {
    for (label, s) in stores().await {
        let g = Uuid::new_v4();
        assert!(s.upsert_guest(g, now()).await.unwrap(), "{label}");
        assert!(!s.upsert_guest(g, now()).await.unwrap(), "{label}");
        let (id, created) = s.upsert_user(&claims("a"), now()).await.unwrap();
        assert!(created, "{label}");
        let (id2, created) = s.upsert_user(&UserClaims { email: "new@example.com".into(), ..claims("a") }, now()).await.unwrap();
        assert_eq!(id, id2, "{label}");
        assert!(!created, "{label}");
    }
}

#[tokio::test]
async fn reservations_count_pending_and_done_and_release() {
    for (label, s) in stores().await {
        let t = now();
        let a = s.reserve(&[spec("guest:x", Some(2))], t).await.unwrap();
        let b = s.reserve(&[spec("guest:x", Some(2))], t).await.unwrap();
        assert!(matches!(s.reserve(&[spec("guest:x", Some(2))], t).await, Err(ReserveError::Exceeded { index: 0, used: 2, .. })), "{label}");
        s.release(&a).await.unwrap();
        let c = s.reserve(&[spec("guest:x", Some(2))], t).await.unwrap();
        s.complete(&b, Some("plan-1")).await.unwrap();
        s.complete(&c, None).await.unwrap();
        let (used, oldest) = s.usage("guest:x", QuotaKind::Week, None, t).await.unwrap();
        assert_eq!(used, 2, "{label}");
        assert_eq!(oldest, Some(t), "{label}");
        // Other subjects and kinds are separate; unlimited never refuses.
        assert_eq!(s.usage("guest:y", QuotaKind::Week, None, t).await.unwrap().0, 0);
        assert_eq!(s.usage("guest:x", QuotaKind::Dish, None, t).await.unwrap().0, 0);
        for _ in 0..3 {
            s.reserve(&[spec("user:admin", None)], t).await.unwrap();
        }
        // Windows: uses before `since` don't count.
        let later = ReserveSpec { since: Some(t + Duration::seconds(1)), ..spec("guest:x", Some(2)) };
        assert!(s.reserve(&[later], t + Duration::seconds(2)).await.is_ok(), "{label}");
    }
}

#[tokio::test]
async fn multi_spec_reservations_are_all_or_nothing() {
    for (label, s) in stores().await {
        let t = now();
        s.reserve(&[spec("ipweek:h", Some(1))], t).await.unwrap();
        let r = s.reserve(&[spec("guest:new", Some(1)), spec("ipweek:h", Some(1))], t).await;
        assert!(matches!(r, Err(ReserveError::Exceeded { index: 1, used: 1, .. })), "{label}");
        assert_eq!(s.usage("guest:new", QuotaKind::Week, None, t).await.unwrap().0, 0, "{label}: nothing inserted");
    }
}

#[tokio::test]
async fn abandoned_pending_reservations_stop_counting() {
    for (label, s) in stores().await {
        let old = now() - Duration::minutes(PENDING_TTL_MINUTES + 1);
        s.reserve(&[spec("guest:crash", Some(1))], old).await.unwrap();
        assert!(s.reserve(&[spec("guest:crash", Some(1))], now()).await.is_ok(), "{label}");
    }
}

#[tokio::test]
async fn parallel_reservations_for_one_unit_admit_exactly_one() {
    for (label, s) in stores().await {
        let t = now();
        let tasks = (0..8).map(|_| {
            let s = s.clone();
            tokio::spawn(async move { s.reserve(&[spec("user:race", Some(1))], t).await.is_ok() })
        });
        let ok = futures::future::join_all(tasks).await.into_iter().filter(|r| *r.as_ref().unwrap()).count();
        assert_eq!(ok, 1, "{label}");
    }
}

#[tokio::test]
async fn plans_save_load_latest_and_move_on_link() {
    for (label, s) in stores().await {
        let g = Uuid::new_v4();
        s.upsert_guest(g, now()).await.unwrap();
        let (u, _) = s.upsert_user(&claims("mover"), now()).await.unwrap();
        let t = now();
        s.save_plan(&plan("p1", None, Some(g), t - Duration::minutes(2))).await.unwrap();
        s.save_plan(&plan("p2", None, Some(g), t - Duration::minutes(1))).await.unwrap();
        s.save_plan(&plan("p3", Some(u), None, t - Duration::minutes(5))).await.unwrap();
        let loaded = s.plan("p1").await.unwrap().unwrap();
        assert_eq!(loaded, plan("p1", None, Some(g), t - Duration::minutes(2)), "{label}");
        assert!(s.plan("nope").await.unwrap().is_none());
        assert_eq!(s.latest_plan(None, Some(g)).await.unwrap().unwrap().id, "p2", "{label}");
        assert_eq!(s.latest_plan(Some(u), None).await.unwrap().unwrap().id, "p3", "{label}");
        assert!(s.latest_plan(None, None).await.unwrap().is_none());

        let moved = s.link_guest(g, u, t).await.unwrap();
        assert_eq!(moved, 2, "{label}");
        assert_eq!(s.latest_plan(Some(u), None).await.unwrap().unwrap().id, "p2", "{label}");
        assert!(s.latest_plan(None, Some(g)).await.unwrap().is_none(), "{label}: claimed plans leave the guest");
        // Updating keeps the row.
        let mut p = s.plan("p2").await.unwrap().unwrap();
        p.body.request = None;
        s.save_plan(&p).await.unwrap();
        assert_eq!(s.plan("p2").await.unwrap().unwrap().body.request, None);
    }
}

#[tokio::test]
async fn feedback_pages_newest_first_with_member_email() {
    for (label, s) in stores().await {
        let (u, _) = s.upsert_user(&claims("fb"), now()).await.unwrap();
        for i in 0..5 {
            let f = NewFeedback {
                ts: now(),
                user_id: (i % 2 == 0).then_some(u),
                guest_id: None,
                rating: Some(4),
                category: "idea".into(),
                message: format!("m{i}"),
                contact: None,
                page: Some("/".into()),
                plan_id: None,
            };
            s.add_feedback(f).await.unwrap();
        }
        let first = s.feedback(3, None).await.unwrap();
        assert_eq!(first.iter().map(|f| f.message.as_str()).collect::<Vec<_>>(), vec!["m4", "m3", "m2"], "{label}");
        assert_eq!(first[0].who, "member");
        assert_eq!(first[0].email.as_deref(), Some("fb@example.com"));
        assert_eq!(first[1].who, "guest");
        assert!(first[1].email.is_none());
        let rest = s.feedback(3, Some(first[2].id)).await.unwrap();
        assert_eq!(rest.iter().map(|f| f.message.as_str()).collect::<Vec<_>>(), vec!["m1", "m0"], "{label}");
    }
}

fn fb(ts: DateTime<Utc>, message: &str) -> NewFeedback {
    NewFeedback {
        ts,
        user_id: None,
        guest_id: None,
        rating: None,
        category: "idea".into(),
        message: message.into(),
        contact: None,
        page: None,
        plan_id: None,
    }
}

#[tokio::test]
async fn purge_applies_the_privacy_page_retention_periods() {
    for (label, s) in stores().await {
        let t = now();
        let months = |m: u32| t.checked_sub_months(chrono::Months::new(m)).unwrap();
        // Old unlinked guest: goes, with its plan and usage.
        let old = Uuid::new_v4();
        s.upsert_guest(old, months(14)).await.unwrap();
        s.save_plan(&plan("old-guest-plan", None, Some(old), months(14))).await.unwrap();
        let ids = s.reserve(&[spec(&format!("guest:{old}"), Some(1))], months(14)).await.unwrap();
        s.complete(&ids, Some("old-guest-plan")).await.unwrap();
        // Guest seen within 13 months: stays.
        let recent = Uuid::new_v4();
        s.upsert_guest(recent, months(14)).await.unwrap();
        s.upsert_guest(recent, months(12)).await.unwrap();
        s.save_plan(&plan("recent-guest-plan", None, Some(recent), months(14))).await.unwrap();
        // Old guest linked to an account: stays, and so does the plan it moved in.
        let linked = Uuid::new_v4();
        let (u, _) = s.upsert_user(&claims("keeper"), months(14)).await.unwrap();
        s.upsert_guest(linked, months(14)).await.unwrap();
        s.save_plan(&plan("claimed-plan", None, Some(linked), months(14))).await.unwrap();
        s.link_guest(linked, u, months(14)).await.unwrap();
        // Usage, events and feedback either side of 24 months.
        let ids = s.reserve(&[spec("user:ancient", None)], months(25)).await.unwrap();
        s.complete(&ids, None).await.unwrap();
        let ids = s.reserve(&[spec("user:ancient", None)], months(23)).await.unwrap();
        s.complete(&ids, None).await.unwrap();
        s.record_event(ev(months(25), "page_view", None, None, json!({}))).await.unwrap();
        s.record_event(ev(months(23), "page_view", None, None, json!({}))).await.unwrap();
        s.add_feedback(fb(months(25), "ancient")).await.unwrap();
        s.add_feedback(fb(months(23), "recent")).await.unwrap();

        let c = s.purge_expired(t).await.unwrap();
        assert_eq!(c, PurgeCounts { guests: 1, plans: 1, usage: 2, events: 1, feedback: 1 }, "{label}");
        assert!(s.plan("old-guest-plan").await.unwrap().is_none(), "{label}");
        assert!(s.plan("recent-guest-plan").await.unwrap().is_some(), "{label}");
        assert_eq!(s.plan("claimed-plan").await.unwrap().unwrap().owner_user, Some(u), "{label}");
        assert_eq!(s.usage(&format!("guest:{old}"), QuotaKind::Week, None, t).await.unwrap().0, 0, "{label}");
        assert_eq!(s.usage("user:ancient", QuotaKind::Week, None, t).await.unwrap().0, 1, "{label}");
        let left = s.feedback(10, None).await.unwrap();
        assert_eq!(left.iter().map(|f| f.message.as_str()).collect::<Vec<_>>(), vec!["recent"], "{label}");
        assert!(s.upsert_guest(old, t).await.unwrap(), "{label}: the old guest is gone");
        assert!(!s.upsert_guest(recent, t).await.unwrap(), "{label}");
        assert!(!s.upsert_guest(linked, t).await.unwrap(), "{label}");
        // Idempotent, and new feedback ids don't collide with remaining ones.
        assert_eq!(s.purge_expired(t).await.unwrap(), PurgeCounts::default(), "{label}");
        let id = s.add_feedback(fb(t, "new")).await.unwrap();
        assert!(id > left[0].id, "{label}");
    }
}

#[test]
fn retention_periods_match_the_privacy_page() {
    let page = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../frontend/src/app/(legal)/privacy/page.tsx")).unwrap();
    assert!(page.contains(&format!("up to {GUEST_RETENTION_MONTHS} months after your last visit")), "guest period");
    assert!(page.contains(&format!("up to {EVENT_RETENTION_MONTHS} months")), "events period");
}

fn ev(ts: DateTime<Utc>, name: &str, user: Option<Uuid>, guest: Option<Uuid>, props: serde_json::Value) -> NewEvent {
    NewEvent { ts, name: name.into(), user_id: user, guest_id: guest, props }
}

async fn seed(s: &Arc<dyn Store>, t: DateTime<Utc>) -> (Uuid, Uuid, Uuid) {
    let (g1, g2, u) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let d = |days: i64, mins: i64| t - Duration::days(days) + Duration::minutes(mins);
    let events = vec![
        // Guest 1 visits 9 days ago, plans a week, hits the guest limit, signs up, returns 8 days later.
        ev(d(9, 0), "guest_first_seen", None, Some(g1), json!({})),
        ev(d(9, 1), "page_view", None, Some(g1), json!({"path": "/"})),
        ev(d(9, 2), "week_generated", None, Some(g1), json!({"tier": "guest", "slots": 3, "ms": 10})),
        ev(d(9, 3), "quota_hit", None, Some(g1), json!({"kind": "week", "tier": "guest"})),
        ev(d(9, 4), "paywall_view", None, Some(g1), json!({})),
        ev(d(9, 5), "sign_up", Some(u), Some(g1), json!({})),
        ev(d(9, 6), "week_generated", Some(u), Some(g1), json!({"tier": "member", "slots": 4, "ms": 10})),
        ev(d(1, 0), "page_view", Some(u), Some(g1), json!({})),
        ev(d(1, 1), "pay_interest", Some(u), Some(g1), json!({"answer": "yes", "offer": "99"})),
        ev(d(1, 2), "meal_swap", Some(u), Some(g1), json!({"tier": "member", "with_request": false})),
        // Guest 2 today.
        ev(t - Duration::minutes(5), "guest_first_seen", None, Some(g2), json!({})),
        ev(t - Duration::minutes(4), "page_view", None, Some(g2), json!({})),
        ev(t - Duration::minutes(3), "dish_generated", None, Some(g2), json!({"tier": "guest"})),
        ev(t - Duration::minutes(2), "feature_locked", None, Some(g2), json!({"feature": "macros", "tier": "guest"})),
        ev(t - Duration::minutes(1), "feedback", None, Some(g2), json!({"category": "bug"})),
        ev(t - Duration::minutes(1), "pay_interest", None, Some(g2), json!({"answer": "no"})),
        // Outside a 30-day window.
        ev(t - Duration::days(40), "page_view", None, Some(Uuid::new_v4()), json!({})),
    ];
    for e in events {
        s.record_event(e).await.unwrap();
    }
    (g1, g2, u)
}

#[tokio::test]
async fn admin_summary_matches_across_stores() {
    // Midday IST so "today" holds the recent events.
    let t = DateTime::parse_from_rfc3339("2026-11-04T07:00:00Z").unwrap().with_timezone(&Utc);
    let mut results = Vec::new();
    for (label, s) in stores().await {
        seed(&s, t).await;
        let sum = s.summary(30, t).await.unwrap();
        assert_eq!(sum.days, 30);
        assert_eq!(sum.daily.len(), 30);
        assert_eq!(sum.daily.last().unwrap().date, "2026-11-04", "{label}");
        assert_eq!(sum.daily.first().unwrap().date, "2026-10-06", "{label}");
        let today = sum.daily.last().unwrap();
        assert_eq!((today.visitors, today.new_guests, today.dishes, today.feedback), (1, 1, 1, 1), "{label}");
        let nine = sum.daily.iter().find(|d| d.date == "2026-10-26").unwrap();
        assert_eq!(
            (nine.visitors, nine.sign_ups, nine.weeks_guest, nine.weeks_member, nine.quota_hits, nine.paywall_views, nine.active_members),
            (1, 1, 1, 1, 1, 1, 1),
            "{label}"
        );
        assert_eq!(sum.totals.visitors, 2, "{label}");
        assert_eq!(sum.totals.guests, 2, "{label}");
        assert_eq!(sum.totals.members, 1, "{label}");
        assert_eq!((sum.totals.weeks, sum.totals.meal_swaps, sum.totals.dishes, sum.totals.feedback), (2, 1, 1, 1), "{label}");
        assert_eq!(
            (sum.funnel.visited, sum.funnel.first_week, sum.funnel.hit_guest_limit, sum.funnel.signed_up, sum.funnel.second_week),
            (2, 1, 2, 1, 1),
            "{label}"
        );
        assert_eq!((sum.retention.signups, sum.retention.returned_d1, sum.retention.returned_d7), (1, 1, 1), "{label}");
        assert_eq!((sum.pay_interest.yes, sum.pay_interest.no), (1, 1), "{label}");
        assert_eq!(sum.quota_hits_by_kind.get("week"), Some(&1));
        assert_eq!(sum.quota_hits_by_kind.get("substitution"), Some(&0), "{label}: every kind present");
        assert_eq!(sum.events_by_name.get("page_view"), Some(&3), "{label}");
        let short = s.summary(1, t).await.unwrap();
        assert_eq!(short.daily.len(), 1);
        assert_eq!(short.totals.visitors, 1, "{label}");
        let mut sum = sum;
        sum.generated_at = t;
        results.push(serde_json::to_value(sum).unwrap());
    }
    if results.len() == 2 {
        assert_eq!(results[0], results[1], "memory and postgres summaries agree");
    }
}
