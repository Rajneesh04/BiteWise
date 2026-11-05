//! "My plans" and saved dishes (freemium.md §9): the store contract and the
//! HTTP endpoints, on MemoryStore and (with `BITEWISE_TEST_DATABASE_URL`) Postgres.

mod common;

use std::sync::Arc;

use axum::http::StatusCode;
use bitewise_backend::entitlements::QuotaKind;
use bitewise_backend::recipes::model::{
    DayPlan, GenerationMode, GenerationSource, MealSlot, NutritionTargets, PlannedMeal, Preferences, Recipe, WeekPlan,
};
use bitewise_backend::store::{
    MemoryStore, PgStore, PlanBody, PlanCursor, ReserveSpec, SavedRecipe, Store, StoredPlan, UserClaims, SAVED_RECIPES_MAX,
};
use chrono::{DateTime, Duration, Utc};
use serde_json::{json, Value};
use sqlx::Row;
use uuid::Uuid;

use common::{app, demo_service, entitlements, has_key, send, As};

/// Typed stores, for checks that look below the trait.
enum Typed {
    Memory(Arc<MemoryStore>),
    Pg(Arc<PgStore>),
}

impl Typed {
    fn dyn_store(&self) -> Arc<dyn Store> {
        match self {
            Typed::Memory(m) => m.clone(),
            Typed::Pg(p) => p.clone(),
        }
    }

    async fn usage_plan_ids(&self) -> Vec<Option<String>> {
        match self {
            Typed::Memory(m) => m.usage_plan_ids(),
            Typed::Pg(p) => sqlx::query("SELECT plan_id FROM usage ORDER BY id")
                .fetch_all(p.pool())
                .await
                .unwrap()
                .iter()
                .map(|r| r.try_get::<Option<String>, _>("plan_id").unwrap())
                .collect(),
        }
    }
}

async fn typed_stores() -> Vec<(&'static str, Typed)> {
    let mut out = vec![("memory", Typed::Memory(Arc::new(MemoryStore::default())))];
    if let Some(url) = std::env::var("BITEWISE_TEST_DATABASE_URL").ok().filter(|v| !v.trim().is_empty()) {
        out.push(("postgres", Typed::Pg(Arc::new(PgStore::fresh_database(&url).await.unwrap()))));
    }
    out
}

/// Postgres keeps microseconds; compare at that precision.
fn now() -> DateTime<Utc> {
    DateTime::from_timestamp_micros(Utc::now().timestamp_micros()).unwrap()
}

fn claims(sub: &str) -> UserClaims {
    UserClaims { sub: sub.into(), email: format!("{sub}@example.com"), name: None, picture: None }
}

fn source() -> GenerationSource {
    GenerationSource { mode: GenerationMode::Demo, provider: "p".into(), model: "m".into(), prompt_version: None }
}

async fn demo_recipes(n: usize) -> Vec<Recipe> {
    let prefs = Preferences { ingredients: vec!["paneer".into(), "rice".into(), "spinach".into()], ..Preferences::default() };
    demo_service().generate_menu(&prefs, vec![], 0, n).await.unwrap().recipes
}

fn meal(slot: MealSlot, recipe: &Recipe, name: &str) -> PlannedMeal {
    PlannedMeal { slot, share: 0.3, targets: NutritionTargets::default(), recipe: Recipe { name: name.into(), ..recipe.clone() }, repeat: false }
}

fn plan(id: &str, user: Option<Uuid>, guest: Option<Uuid>, created: DateTime<Utc>, updated: DateTime<Utc>, day0: Vec<PlannedMeal>) -> StoredPlan {
    let wp = WeekPlan {
        id: id.into(),
        days: vec![DayPlan { index: 0, name: "Monday".into(), meals: day0 }],
        meal_slots: vec![MealSlot::Lunch, MealSlot::Snack, MealSlot::Dinner],
        slot_shares: vec![],
        daily_targets: NutritionTargets::default(),
        source: source(),
        warnings: vec![],
    };
    StoredPlan {
        id: id.into(),
        owner_user: user,
        owner_guest: guest,
        body: PlanBody { plan: wp, preferences: Preferences::default(), request: Some(format!("wish {id}")) },
        created_at: created,
        updated_at: updated,
    }
}

async fn all_pages(s: &Arc<dyn Store>, user: Option<Uuid>, guest: Option<Uuid>, limit: u32) -> Vec<String> {
    let mut out = Vec::new();
    let mut cursor: Option<PlanCursor> = None;
    loop {
        let page = s.list_plans(user, guest, limit, cursor.as_ref()).await.unwrap();
        assert!(page.len() <= limit as usize);
        out.extend(page.iter().map(|p| p.id.clone()));
        match page.last() {
            Some(last) if page.len() == limit as usize => cursor = Some(PlanCursor::decode(&PlanCursor::after(last).encode()).unwrap()),
            _ => break,
        }
    }
    out
}

// ---------- store ----------

#[tokio::test]
async fn plans_list_by_updated_at_with_id_ties_and_owner_rules() {
    let rs = demo_recipes(2).await;
    for (label, t) in typed_stores().await {
        let s = t.dyn_store();
        let (u, _) = s.upsert_user(&claims("lister"), now()).await.unwrap();
        let (other, _) = s.upsert_user(&claims("other"), now()).await.unwrap();
        let g = Uuid::new_v4();
        s.upsert_guest(g, now()).await.unwrap();
        let t0 = now();
        let m = |n: i64| t0 - Duration::minutes(n);
        // created order differs from updated order on purpose.
        let day0 = vec![
            meal(MealSlot::Dinner, &rs[0], "Rajma Chawal"),
            meal(MealSlot::Lunch, &rs[1], "Masala Dosa"),
            meal(MealSlot::Snack, &rs[0], "Rajma Chawal"),
        ];
        s.save_plan(&plan("a", Some(u), None, m(50), m(1), day0)).await.unwrap();
        s.save_plan(&plan("b", Some(u), None, m(40), m(30), vec![])).await.unwrap();
        s.save_plan(&plan("c", Some(u), None, m(30), m(10), vec![])).await.unwrap();
        s.save_plan(&plan("d", Some(u), None, m(20), m(10), vec![])).await.unwrap();
        s.save_plan(&plan("e", Some(u), Some(g), m(10), m(20), vec![])).await.unwrap(); // claimed from the guest
        s.save_plan(&plan("x", Some(other), None, m(1), m(1), vec![])).await.unwrap();
        s.save_plan(&plan("g1", None, Some(g), m(5), m(5), vec![])).await.unwrap();

        let first = s.list_plans(Some(u), None, 10, None).await.unwrap();
        assert_eq!(first.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), vec!["a", "d", "c", "e", "b"], "{label}");
        let a = &first[0];
        assert_eq!(a.preview, vec!["Masala Dosa", "Rajma Chawal"], "{label}: slot order, distinct");
        assert_eq!(a.meal_slots, vec![MealSlot::Lunch, MealSlot::Snack, MealSlot::Dinner]);
        assert_eq!((a.days, a.request.as_deref(), a.created_at, a.updated_at), (1, Some("wish a"), m(50), m(1)), "{label}");
        for limit in [1, 2, 3, 5] {
            assert_eq!(all_pages(&s, Some(u), None, limit).await, vec!["a", "d", "c", "e", "b"], "{label} limit {limit}");
        }
        // Guests list only their unclaimed plans; a member's guest id doesn't widen their list.
        assert_eq!(all_pages(&s, None, Some(g), 2).await, vec!["g1"], "{label}");
        assert_eq!(all_pages(&s, Some(other), Some(g), 2).await, vec!["x"], "{label}");
        assert!(s.list_plans(None, None, 10, None).await.unwrap().is_empty(), "{label}");
        assert!(PlanCursor::decode("not a cursor").is_none());
    }
}

#[tokio::test]
async fn deleting_a_plan_needs_its_owner_and_keeps_the_usage_row() {
    for (label, t) in typed_stores().await {
        let s = t.dyn_store();
        let (u, _) = s.upsert_user(&claims("deleter"), now()).await.unwrap();
        let (other, _) = s.upsert_user(&claims("intruder"), now()).await.unwrap();
        let g = Uuid::new_v4();
        s.upsert_guest(g, now()).await.unwrap();
        let t0 = now();
        s.save_plan(&plan("mine", Some(u), Some(g), t0, t0, vec![])).await.unwrap();
        s.save_plan(&plan("keep", Some(u), None, t0, t0, vec![])).await.unwrap();
        let subject = format!("user:{u}");
        let ids = s.reserve(&[ReserveSpec { subject: subject.clone(), kind: QuotaKind::Week, limit: Some(4), since: None }], t0).await.unwrap();
        s.complete(&ids, Some("mine")).await.unwrap();
        let ids = s.reserve(&[ReserveSpec { subject: subject.clone(), kind: QuotaKind::Week, limit: Some(4), since: None }], t0).await.unwrap();
        s.complete(&ids, Some("keep")).await.unwrap();

        assert!(!s.delete_plan("mine", Some(other), None).await.unwrap(), "{label}");
        assert!(!s.delete_plan("mine", None, Some(g)).await.unwrap(), "{label}: claimed plans are no longer the guest's");
        assert!(!s.delete_plan("mine", None, None).await.unwrap(), "{label}");
        assert!(!s.delete_plan("nope", Some(u), None).await.unwrap(), "{label}");
        assert!(s.delete_plan("mine", Some(u), None).await.unwrap(), "{label}");
        assert!(!s.delete_plan("mine", Some(u), None).await.unwrap(), "{label}");
        assert!(s.plan("mine").await.unwrap().is_none(), "{label}");
        assert!(s.plan("keep").await.unwrap().is_some(), "{label}");
        assert_eq!(s.usage(&subject, QuotaKind::Week, None, t0).await.unwrap().0, 2, "{label}: the use still counts");
        assert_eq!(t.usage_plan_ids().await, vec![None, Some("keep".to_string())], "{label}");
    }
}

fn saved(id: &str, at: DateTime<Utc>) -> SavedRecipe {
    SavedRecipe { recipe_id: id.into(), recipe: json!({"id": id, "name": format!("dish {id}")}), saved_at: at }
}

#[tokio::test]
async fn saved_recipes_upsert_list_newest_first_cap_and_survive_purges() {
    for (label, t) in typed_stores().await {
        let s = t.dyn_store();
        let (u, _) = s.upsert_user(&claims("saver"), now()).await.unwrap();
        let (v, _) = s.upsert_user(&claims("someone"), now()).await.unwrap();
        let t0 = now();
        let m = |n: i64| t0 - Duration::minutes(n);
        assert_eq!(s.save_recipes(u, &[saved("r1", m(3)), saved("r2", m(2)), saved("r3", m(2))], 200).await.unwrap(), 3, "{label}");
        s.save_recipes(v, &[saved("r1", m(9))], 200).await.unwrap();
        let ids = |rows: Vec<SavedRecipe>| rows.into_iter().map(|r| r.recipe_id).collect::<Vec<_>>();
        assert_eq!(ids(s.saved_recipes(u, 200).await.unwrap()), vec!["r3", "r2", "r1"], "{label}");
        // Saving again replaces the recipe and refreshes saved_at.
        let mut again = saved("r1", m(0));
        again.recipe["name"] = json!("renamed");
        assert_eq!(s.save_recipes(u, &[again], 200).await.unwrap(), 1);
        let rows = s.saved_recipes(u, 200).await.unwrap();
        assert_eq!((rows[0].recipe_id.as_str(), rows[0].recipe["name"].as_str(), rows[0].saved_at), ("r1", Some("renamed"), m(0)), "{label}");
        assert_eq!(s.count_saved(u).await.unwrap(), 3, "{label}");
        assert_eq!(ids(s.saved_recipes(u, 2).await.unwrap()).len(), 2);

        // Cap: new ids past it are left out, existing ones still update.
        assert_eq!(s.save_recipes(u, &[saved("r4", m(0)), saved("r5", m(0)), saved("r2", m(0))], 4).await.unwrap(), 2, "{label}");
        assert_eq!(s.count_saved(u).await.unwrap(), 4, "{label}");
        assert!(s.saved_recipes(u, 200).await.unwrap().iter().all(|r| r.recipe_id != "r5"), "{label}");

        assert!(s.delete_saved(u, "r4").await.unwrap(), "{label}");
        assert!(!s.delete_saved(u, "r4").await.unwrap(), "{label}");
        assert_eq!(s.count_saved(u).await.unwrap(), 3);
        assert_eq!(s.count_saved(v).await.unwrap(), 1, "{label}: per user");

        // Retention never removes saved dishes.
        s.purge_expired(t0 + Duration::days(365 * 30)).await.unwrap();
        assert_eq!(s.count_saved(u).await.unwrap(), 3, "{label}");

        if let Typed::Pg(pg) = &t {
            // Deleting the account (by hand) takes the saved dishes with it.
            sqlx::query("DELETE FROM users WHERE id = $1").bind(u).execute(pg.pool()).await.unwrap();
            assert_eq!(s.count_saved(u).await.unwrap(), 0);
            assert_eq!(s.count_saved(v).await.unwrap(), 1);
        }
    }
}

// ---------- HTTP: plans ----------

fn week_body(request: &str) -> Value {
    json!({
        "preferences": {"ingredients": ["paneer", "spinach", "rice", "oats", "banana", "chickpeas"], "servings": 2, "max_cook_minutes": 40, "diet": "vegetarian"},
        "daily_targets": {"calories": 2100, "protein_g": 110, "carbs_g": 250, "fat_g": 75},
        "meal_slots": ["lunch", "snack", "dinner"],
        "request": request,
    })
}

fn rfc3339(v: &Value) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(v.as_str().unwrap_or_else(|| panic!("not a timestamp: {v}"))).unwrap().with_timezone(&Utc)
}

#[tokio::test]
async fn plans_endpoint_pages_summaries_and_swaps_move_a_plan_to_the_top() {
    for (label, t) in typed_stores().await {
        let app = app(t.dyn_store(), entitlements());
        let me = As::admin();
        let mut ids = Vec::new();
        let mut weeks = Vec::new();
        for i in 0..3 {
            let r = send(&app, &me, "POST", "/api/week", Some(week_body(&format!("wish {i}")))).await;
            assert_eq!(r.status, StatusCode::OK, "{label}: {}", r.json);
            ids.push(r.json["id"].as_str().unwrap().to_string());
            weeks.push(r.json);
        }
        let page = send(&app, &me, "GET", "/api/plans?limit=2", None).await;
        assert_eq!(page.status, StatusCode::OK, "{label}: {}", page.json);
        let items = page.json["items"].as_array().unwrap();
        assert_eq!(items.iter().map(|p| p["id"].as_str().unwrap()).collect::<Vec<_>>(), vec![ids[2].as_str(), ids[1].as_str()], "{label}");
        let top = &items[0];
        assert_eq!(top["meal_slots"], json!(["lunch", "snack", "dinner"]));
        assert_eq!(top["days"], 7);
        assert_eq!(top["request"], "wish 2");
        let mut expect: Vec<String> = Vec::new();
        for m in weeks[2]["days"][0]["meals"].as_array().unwrap() {
            let name = m["recipe"]["name"].as_str().unwrap().to_string();
            if !expect.contains(&name) && expect.len() < 3 {
                expect.push(name);
            }
        }
        assert_eq!(top["preview"], json!(expect), "{label}");
        assert!(rfc3339(&top["updated_at"]) >= rfc3339(&top["created_at"]));
        let next = page.json["next_before"].as_str().unwrap().to_string();
        let rest = send(&app, &me, "GET", &format!("/api/plans?limit=2&before={next}"), None).await.json;
        assert_eq!(rest["items"].as_array().unwrap().len(), 1, "{label}");
        assert_eq!(rest["items"][0]["id"], ids[0].as_str());
        assert_eq!(rest["next_before"], Value::Null, "{label}");
        assert_eq!(send(&app, &me, "GET", "/api/plans", None).await.json["items"].as_array().unwrap().len(), 3);
        assert_eq!(send(&app, &me, "GET", "/api/plans?limit=0", None).await.json["items"].as_array().unwrap().len(), 1, "limit clamps to 1");
        let bad = send(&app, &me, "GET", "/api/plans?before=garbage", None).await;
        assert_eq!(bad.status, StatusCode::UNPROCESSABLE_ENTITY, "{label}");
        assert_eq!(bad.json["error"]["fields"][0]["field"], "before");

        // Timestamps on the single-plan endpoints.
        for path in [format!("/api/plans/{}", ids[0]), "/api/plans/latest".to_string()] {
            let r = send(&app, &me, "GET", &path, None).await.json;
            assert!(rfc3339(&r["created_at"]) <= rfc3339(&r["updated_at"]), "{label} {path}: {r}");
            assert!(r["plan"].is_object() && r["preferences"].is_object());
        }

        // A swap bumps updated_at, so the oldest week moves to the top.
        let r = send(&app, &me, "POST", "/api/week/meals/swap", Some(json!({"plan_id": ids[0], "day": 0, "slot": "lunch"}))).await;
        assert_eq!(r.status, StatusCode::OK, "{label}: {}", r.json);
        let page = send(&app, &me, "GET", "/api/plans", None).await.json;
        assert_eq!(page["items"][0]["id"], ids[0].as_str(), "{label}");
        assert_eq!(page["items"][0]["preview"][0], r.json["recipe"]["name"], "{label}: preview follows the swap");

        // Nobody else sees them.
        for who in [As::member("stranger@example.com"), As::guest(), As::Nobody] {
            let r = send(&app, &who, "GET", "/api/plans", None).await;
            assert_eq!(r.status, StatusCode::OK, "{label}");
            assert_eq!(r.json, json!({"items": [], "next_before": null}), "{label} {who:?}");
        }
    }
}

async fn used_weeks(app: &axum::Router, who: &As) -> u64 {
    let me = send(app, who, "GET", "/api/me", None).await.json;
    me["quotas"].as_array().unwrap().iter().find(|q| q["kind"] == "week").unwrap()["used"].as_u64().unwrap()
}

#[tokio::test]
async fn deleting_a_plan_is_owner_only_and_keeps_the_quota_use() {
    for (label, t) in typed_stores().await {
        let app = app(t.dyn_store(), entitlements());
        let guest = Uuid::new_v4().to_string();
        let g = As::Guest(guest.clone());
        let id = send(&app, &g, "POST", "/api/week", Some(week_body("x"))).await.json["id"].as_str().unwrap().to_string();
        let del = format!("/api/plans/{id}/delete");
        for who in [As::guest(), As::member("other@example.com"), As::Nobody] {
            let r = send(&app, &who, "POST", &del, Some(json!({}))).await;
            assert_eq!(r.status, StatusCode::NOT_FOUND, "{label} {who:?}");
            assert_eq!(r.json["error"]["code"], "not_found");
        }
        let guest_list = send(&app, &g, "GET", "/api/plans", None).await.json;
        assert_eq!(guest_list["items"][0]["id"], id.as_str(), "{label}: guests list their own week");
        let r = send(&app, &g, "POST", &del, None).await;
        assert_eq!(r.status, StatusCode::NO_CONTENT, "{label}: {}", r.json);
        assert!(r.raw.is_empty());
        assert_eq!(send(&app, &g, "GET", &format!("/api/plans/{id}"), None).await.status, StatusCode::NOT_FOUND, "{label}");
        assert_eq!(send(&app, &g, "POST", &del, None).await.status, StatusCode::NOT_FOUND, "{label}");
        assert_eq!(used_weeks(&app, &g).await, 1, "{label}: deleting doesn't give the week back");
        let again = send(&app, &g, "POST", "/api/week", Some(week_body("x"))).await;
        assert_eq!(again.status, StatusCode::FORBIDDEN, "{label}");
        assert!(t.usage_plan_ids().await.iter().all(Option::is_none), "{label}: usage link cleared");

        // Members: the claimed plan can't be deleted with the old guest cookie alone.
        let guest2 = Uuid::new_v4().to_string();
        let g2 = As::Guest(guest2.clone());
        let id2 = send(&app, &g2, "POST", "/api/week", Some(week_body("y"))).await.json["id"].as_str().unwrap().to_string();
        let member = As::Member { sub: "google:owner@example.com".into(), email: "owner@example.com".into(), guest: Some(guest2) };
        assert_eq!(send(&app, &member, "POST", "/api/auth/session", Some(json!({}))).await.status, StatusCode::OK);
        let del2 = format!("/api/plans/{id2}/delete");
        assert_eq!(send(&app, &g2, "POST", &del2, None).await.status, StatusCode::NOT_FOUND, "{label}");
        assert_eq!(send(&app, &member, "POST", &del2, None).await.status, StatusCode::NO_CONTENT, "{label}");
        assert_eq!(send(&app, &member, "GET", "/api/plans", None).await.json["items"], json!([]), "{label}");
    }
}

// ---------- HTTP: saved dishes ----------

async fn member_recipes(app: &axum::Router, who: &As) -> Vec<Value> {
    let body = json!({"preferences": {"ingredients": ["paneer", "spinach", "rice"], "servings": 2}, "meal_slot": "lunch"});
    let r = send(app, who, "POST", "/api/menu", Some(body)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);
    r.json["recipes"].as_array().unwrap().clone()
}

fn with_id(r: &Value, id: &str) -> Value {
    let mut r = r.clone();
    r["id"] = json!(id);
    r
}

#[tokio::test]
async fn saved_dishes_are_for_members_only() {
    for (label, t) in typed_stores().await {
        let app = app(t.dyn_store(), entitlements());
        for who in [As::guest(), As::Nobody, As::Ip("203.0.113.7")] {
            for (method, path, body) in [
                ("GET", "/api/saved", None),
                ("POST", "/api/saved", Some(json!({"recipe": {}}))),
                ("POST", "/api/saved/import", Some(json!({"recipes": []}))),
                ("POST", "/api/saved/abc/delete", None),
            ] {
                let r = send(&app, &who, method, path, body).await;
                assert_eq!(r.status, StatusCode::FORBIDDEN, "{label} {who:?} {path}");
                assert_eq!(r.json["error"]["code"], "sign_in_required");
                assert_eq!(r.json["error"]["feature"], "saved_sync", "{label} {path}");
            }
        }
        let m = As::member("empty@example.com");
        assert_eq!(send(&app, &m, "GET", "/api/saved", None).await.json, json!({"items": []}), "{label}");
    }
}

#[tokio::test]
async fn saving_recomputes_nutrition_strips_source_and_upserts() {
    for (label, t) in typed_stores().await {
        let store = t.dyn_store();
        let app = app(store.clone(), entitlements());
        let m = As::member("cook@example.com");
        let rs = member_recipes(&app, &m).await;
        let real = rs[0]["nutrition"].clone();
        assert!(real["per_serving"]["calories"].as_f64().unwrap() > 50.0);

        // A tampered copy: fake numbers, a source, a fake dataset match.
        let mut fake = rs[0].clone();
        fake["nutrition"]["per_serving"]["calories"] = json!(1);
        fake["nutrition"]["total"]["protein_g"] = json!(999);
        fake["source"] = json!({"mode": "live", "provider": "secret", "model": "secret-model"});
        fake["ingredients"][0]["nutrition_match"] = json!("unicorn");
        let r = send(&app, &m, "POST", "/api/saved", Some(json!({"recipe": fake}))).await;
        assert_eq!(r.status, StatusCode::CREATED, "{label}: {}", r.json);
        assert_eq!(r.json["recipe"]["nutrition"], real, "{label}: server numbers");
        assert_eq!(r.json["recipe"]["target_check"]["status"], "unverifiable", "{label}: client check not trusted when numbers disagree");
        assert_ne!(r.json["recipe"]["ingredients"][0]["nutrition_match"], "unicorn");
        assert!(!has_key(&r.json, "source"), "{label}");
        let first_saved = rfc3339(&r.json["saved_at"]);
        let u = store.upsert_user(&claims_of("cook@example.com"), Utc::now()).await.unwrap().0;
        let row = &store.saved_recipes(u, 10).await.unwrap()[0];
        assert!(!has_key(&row.recipe, "source"), "{label}: stored without source");
        assert_eq!(row.recipe["nutrition"], real, "{label}: stored with server numbers");

        let list = send(&app, &m, "GET", "/api/saved", None).await.json;
        let items = list["items"].as_array().unwrap();
        assert_eq!(items.len(), 1, "{label}");
        assert_eq!(items[0]["recipe"]["id"], rs[0]["id"]);
        assert_eq!(items[0]["recipe"]["nutrition"], real, "{label}");
        assert!(!has_key(&list, "source"));

        // An honest copy keeps its target check; a guest-style copy (macros nulled) gets nutrition filled in.
        let r = send(&app, &m, "POST", "/api/saved", Some(json!({"recipe": rs[1]}))).await;
        assert_eq!(r.status, StatusCode::CREATED, "{label}: {}", r.json);
        assert_eq!(r.json["recipe"]["target_check"], rs[1]["target_check"], "{label}");
        let mut stripped = rs[2].clone();
        stripped["nutrition"] = Value::Null;
        stripped["target_check"] = Value::Null;
        let r = send(&app, &m, "POST", "/api/saved", Some(json!({"recipe": stripped}))).await;
        assert_eq!(r.status, StatusCode::CREATED, "{label}: {}", r.json);
        assert_eq!(r.json["recipe"]["nutrition"], rs[2]["nutrition"], "{label}");

        // Saving again updates in place and moves it to the top.
        let mut renamed = rs[0].clone();
        renamed["name"] = json!("Renamed Dal");
        let r = send(&app, &m, "POST", "/api/saved", Some(json!({"recipe": renamed}))).await;
        assert_eq!(r.status, StatusCode::CREATED);
        assert!(rfc3339(&r.json["saved_at"]) >= first_saved);
        let list = send(&app, &m, "GET", "/api/saved", None).await.json;
        let names: Vec<&str> = list["items"].as_array().unwrap().iter().map(|i| i["recipe"]["name"].as_str().unwrap()).collect();
        assert_eq!(names.len(), 3, "{label}");
        assert_eq!(names[0], "Renamed Dal", "{label}");

        // Validation.
        let mut no_ings = rs[0].clone();
        no_ings["ingredients"] = json!([]);
        let r = send(&app, &m, "POST", "/api/saved", Some(json!({"recipe": no_ings}))).await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{label}: {}", r.json);
        assert_eq!(r.json["error"]["code"], "invalid_input");
        assert_eq!(r.json["error"]["fields"][0]["field"], "recipe.ingredients");
        let r = send(&app, &m, "POST", "/api/saved", Some(json!({"recipe": with_id(&rs[0], "bad/id")}))).await;
        assert_eq!(r.json["error"]["fields"][0]["field"], "recipe.id", "{label}");
        assert_eq!(send(&app, &m, "POST", "/api/saved", Some(json!({"recipe": "text"}))).await.status, StatusCode::BAD_REQUEST);
        let mut huge = rs[0].clone();
        huge["description"] = json!("x".repeat(70 * 1024));
        let r = send(&app, &m, "POST", "/api/saved", Some(json!({"recipe": huge}))).await;
        assert_eq!(r.status, StatusCode::PAYLOAD_TOO_LARGE, "{label}");
        assert_eq!(r.json["error"]["code"], "payload_too_large");

        // Delete: 204 whether or not it was saved; bad ids are refused.
        let id = rs[0]["id"].as_str().unwrap();
        for _ in 0..2 {
            let r = send(&app, &m, "POST", &format!("/api/saved/{id}/delete"), None).await;
            assert_eq!(r.status, StatusCode::NO_CONTENT, "{label}");
        }
        assert_eq!(send(&app, &m, "GET", "/api/saved", None).await.json["items"].as_array().unwrap().len(), 2, "{label}");
        let r = send(&app, &m, "POST", "/api/saved/bad%20id/delete", None).await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{label}");
        assert_eq!(r.json["error"]["fields"][0]["field"], "recipe_id");
        // Another member's list is separate.
        assert_eq!(send(&app, &As::member("else@example.com"), "GET", "/api/saved", None).await.json["items"], json!([]));

        let admin = As::admin();
        let s = send(&app, &admin, "GET", "/api/admin/summary?days=1", None).await.json;
        assert_eq!(s["events_by_name"]["recipe_saved"], 4, "{label}: {s}");
        assert_eq!(s["events_by_name"]["recipe_unsaved"], 1, "{label}: only real deletes");
    }
}

fn claims_of(email: &str) -> UserClaims {
    UserClaims { sub: format!("google:{email}"), email: email.into(), name: None, picture: None }
}

#[tokio::test]
async fn import_moves_browser_dishes_skips_invalid_ones_and_caps_at_200() {
    for (label, t) in typed_stores().await {
        let app = app(t.dyn_store(), entitlements());
        let m = As::member("mover@example.com");
        let rs = member_recipes(&app, &m).await;
        // The browser's guest copies: macros nulled, newest first.
        let guestish = |r: &Value, id: &str| {
            let mut r = with_id(r, id);
            r["nutrition"] = Value::Null;
            r["target_check"] = Value::Null;
            r["match_reasons"] = json!([]);
            r
        };
        let mut no_steps = rs[1].clone();
        no_steps["steps"] = json!([]);
        let batch = json!([
            guestish(&rs[0], "first"),
            {},
            "text",
            no_steps,
            guestish(&rs[1], "second"),
            guestish(&rs[2], "first"),
            with_id(&rs[0], "bad id")
        ]);
        let r = send(&app, &m, "POST", "/api/saved/import", Some(json!({"recipes": batch}))).await;
        assert_eq!(r.status, StatusCode::OK, "{label}: {}", r.json);
        assert_eq!((r.json["imported"].as_u64(), r.json["skipped"].as_u64()), (Some(2), Some(5)), "{label}: {}", r.json);
        let items = r.json["items"].as_array().unwrap();
        assert_eq!(items.iter().map(|i| i["recipe"]["id"].as_str().unwrap()).collect::<Vec<_>>(), vec!["first", "second"], "{label}");
        assert!(items[0]["recipe"]["nutrition"]["per_serving"].is_object(), "{label}: nutrition computed on import");
        assert!(items.iter().all(|i| i["saved_at"].is_string()));

        let too_many: Vec<Value> = (0..=SAVED_RECIPES_MAX).map(|i| guestish(&rs[0], &format!("x{i}"))).collect();
        let r = send(&app, &m, "POST", "/api/saved/import", Some(json!({"recipes": too_many}))).await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{label}");
        assert_eq!(r.json["error"]["fields"][0]["field"], "recipes");

        for (from, imported) in [(0, 100), (100, 98)] {
            let batch: Vec<Value> = (from..from + 100).map(|i| guestish(&rs[i % 3], &format!("bulk-{i}"))).collect();
            let r = send(&app, &m, "POST", "/api/saved/import", Some(json!({"recipes": batch}))).await;
            assert_eq!(r.status, StatusCode::OK, "{label}: {}", r.json);
            assert_eq!(r.json["imported"], imported, "{label}");
            assert_eq!(r.json["items"].as_array().unwrap().len(), 2 + imported + from, "{label}");
        }
        let full = send(&app, &m, "POST", "/api/saved", Some(json!({"recipe": with_id(&rs[0], "one-more")}))).await;
        assert_eq!(full.status, StatusCode::UNPROCESSABLE_ENTITY, "{label}");
        assert_eq!(full.json["error"]["fields"][0]["field"], "recipe");
        assert_eq!(full.json["error"]["fields"][0]["message"], "You can save up to 200 dishes. Remove some first.");
        assert_eq!(
            send(&app, &m, "POST", "/api/saved", Some(json!({"recipe": with_id(&rs[0], "first")}))).await.status,
            StatusCode::CREATED,
            "{label}: re-saving at the cap is fine"
        );
        let list = send(&app, &m, "GET", "/api/saved", None).await.json;
        assert_eq!(list["items"].as_array().unwrap().len(), 200, "{label}");
        assert_eq!(list["items"][0]["recipe"]["id"], "first");
    }
}

#[tokio::test]
async fn saved_events_carry_their_props() {
    let store = Arc::new(MemoryStore::default());
    let app = app(store.clone(), entitlements());
    let m = As::member("events@example.com");
    let rs = member_recipes(&app, &m).await;
    send(&app, &m, "POST", "/api/saved/import", Some(json!({"recipes": [rs[0], rs[1]]}))).await;
    send(&app, &m, "POST", "/api/saved", Some(json!({"recipe": rs[2]}))).await;
    send(&app, &m, "POST", &format!("/api/saved/{}/delete", rs[2]["id"].as_str().unwrap()), None).await;
    send(&app, &As::guest(), "GET", "/api/saved", None).await;
    let ev = store.events();
    let find = |name: &str| ev.iter().find(|e| e.name == name).unwrap_or_else(|| panic!("{name}"));
    assert_eq!(find("saved_import").props, json!({"n": 2}));
    assert!(find("recipe_saved").user_id.is_some());
    assert!(find("recipe_unsaved").user_id.is_some());
    assert_eq!(find("feature_locked").props, json!({"feature": "saved_sync", "tier": "guest"}));
}
