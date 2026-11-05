//! Freemium over HTTP: identity, quotas, feature locks, response views,
//! stored plans, sign-in, events, feedback and admin. Store-backed tests run
//! on MemoryStore and, with `BITEWISE_TEST_DATABASE_URL`, on Postgres.

mod common;

use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use axum::http::StatusCode;
use bitewise_backend::ai::{DraftIngredient, DraftRecipe, DraftSubstitute, GenerationContext, GenerationError, RecipeGenerator};
use bitewise_backend::api::guard::LaunchSettings;
use bitewise_backend::entitlements::{EntitlementSettings, Features, QuotaKind, TierConfig, GUEST};
use bitewise_backend::nutrition::{NutritionSource, StaticNutritionDb, Unit};
use bitewise_backend::recipes::model::{GenerationMode, GenerationSource, Recipe};
use bitewise_backend::recipes::MenuService;
use bitewise_backend::store::{
    AdminSummary, FeedbackItem, MemoryStore, NewEvent, NewFeedback, PlanCursor, PlanSummary, PurgeCounts, ReserveError, ReserveSpec, SavedRecipe,
    Store, StoreResult, StoredPlan, UserClaims,
};
use chrono::{DateTime, Utc};
use serde_json::{json, Value};

use common::{app, app_with, demo_service, entitlements, has_key, send, send_with, stores, As, ADMIN_EMAIL};

const KEY: &str = "0123456789abcdef-test-key";

fn balanced() -> Value {
    json!({"calories": 2100, "protein_g": 110, "carbs_g": 250, "fat_g": 75})
}

fn prefs() -> Value {
    json!({"ingredients": ["paneer", "spinach", "rice", "oats", "banana", "chickpeas"], "servings": 2, "max_cook_minutes": 40, "diet": "vegetarian"})
}

fn week_body() -> Value {
    json!({"preferences": prefs(), "daily_targets": balanced(), "meal_slots": ["lunch", "snack", "dinner"]})
}

fn menu_body() -> Value {
    json!({"preferences": {"ingredients": ["paneer", "spinach", "rice"], "servings": 2}, "meal_slot": "lunch"})
}

fn quota<'a>(me: &'a Value, kind: &str) -> &'a Value {
    me["quotas"].as_array().unwrap().iter().find(|q| q["kind"] == kind).unwrap()
}

async fn used(app: &axum::Router, who: &As, kind: &str) -> u64 {
    let me = send(app, who, "GET", "/api/me", None).await.json;
    quota(&me, kind)["used"].as_u64().unwrap()
}

fn recipes_of_week(plan: &Value) -> Vec<&Value> {
    plan["days"].as_array().unwrap().iter().flat_map(|d| d["meals"].as_array().unwrap().iter().map(|m| &m["recipe"])).collect()
}

/// Fails every model call after `delay`; or, with `slow_dish`, returns a dish
/// over the time limit (rejected by the checks).
struct Failing {
    delay: Duration,
    slow_dish: bool,
}

#[async_trait]
impl RecipeGenerator for Failing {
    fn source(&self) -> GenerationSource {
        GenerationSource { mode: GenerationMode::Live, provider: "secret-provider".into(), model: "secret-model".into(), prompt_version: None }
    }
    async fn generate_menu(&self, ctx: &GenerationContext, _: usize) -> Result<Vec<DraftRecipe>, GenerationError> {
        self.regenerate_recipe(ctx).await.map(|d| vec![d])
    }
    async fn regenerate_recipe(&self, _: &GenerationContext) -> Result<DraftRecipe, GenerationError> {
        tokio::time::sleep(self.delay).await;
        if !self.slow_dish {
            return Err(GenerationError::Provider("upstream said no".into()));
        }
        Ok(DraftRecipe {
            name: "Slow Stew".into(),
            traditional_name: None,
            description: "d".into(),
            cuisine: "Indian".into(),
            servings: 2,
            prep_minutes: 30,
            cook_minutes: 90,
            ingredients: vec![DraftIngredient { name: "rice".into(), quantity: 100.0, unit: Unit::G }],
            steps: vec!["a".into(), "b".into(), "c".into()],
            match_reasons: vec![],
            substitutions: vec![],
            model_calories_per_serving: None,
        })
    }
    async fn suggest_substitutions(&self, _: &GenerationContext, _: &Recipe, _: &str) -> Result<Vec<DraftSubstitute>, GenerationError> {
        Err(GenerationError::Provider("no".into()))
    }
}

fn failing(delay: Duration, slow_dish: bool) -> Arc<MenuService> {
    let db: Arc<dyn NutritionSource> = Arc::new(StaticNutritionDb::builtin());
    Arc::new(MenuService::new(Arc::new(Failing { delay, slow_dish }), db))
}

/// Guest config with every customisation locked and three slots.
fn locked_guest() -> EntitlementSettings {
    let features =
        Features { custom_targets: false, special_requests: false, cuisines: false, ingredient_swaps: false, max_slots: 3, ..GUEST.features };
    EntitlementSettings { guest: TierConfig { features, ..GUEST }, ..entitlements() }
}

// ---------- identity and /api/me ----------

#[tokio::test]
async fn me_describes_each_tier() {
    for (label, store) in stores().await {
        let app = app(store, entitlements());
        let g = send(&app, &As::guest(), "GET", "/api/me", None).await;
        assert_eq!(g.status, StatusCode::OK, "{label}");
        let me = g.json;
        assert_eq!(me["tier"], "guest");
        assert_eq!(me["user"], Value::Null);
        assert_eq!(
            me["features"],
            json!({"macros": false, "pdf": false, "export": false, "import": false, "custom_targets": true, "special_requests": true, "cuisines": true, "ingredient_swaps": true, "max_slots": 4})
        );
        assert_eq!(
            quota(&me, "week").clone(),
            json!({"kind": "week", "limit": 1, "used": 0, "remaining": 1, "window": "lifetime", "resets_at": null})
        );
        assert_eq!(quota(&me, "meal_swap")["limit"], 3);
        assert_eq!(quota(&me, "dish")["window"], "day");
        assert!(quota(&me, "dish")["resets_at"].is_string(), "day windows reset at IST midnight");
        assert_eq!(quota(&me, "substitution")["limit"], 3);

        let m = send(&app, &As::member("ana@example.com"), "GET", "/api/me", None).await.json;
        assert_eq!(m["tier"], "member", "{label}");
        assert_eq!(m["user"]["email"], "ana@example.com");
        assert_eq!(m["features"]["macros"], true);
        assert_eq!(quota(&m, "week")["limit"], 4);
        assert_eq!(quota(&m, "week")["window"], "30d");
        assert_eq!(quota(&m, "week")["resets_at"], Value::Null, "nothing used yet");

        let a = send(&app, &As::member(&ADMIN_EMAIL.to_uppercase()), "GET", "/api/me", None).await.json;
        assert_eq!(a["tier"], "admin", "{label}: admin emails match case-insensitively");
        assert!(a["quotas"].as_array().unwrap().iter().all(|q| q["limit"].is_null() && q["remaining"].is_null()));
    }
}

#[tokio::test]
async fn identity_headers_are_trusted_only_with_the_key_or_without_a_configured_key() {
    let store: Arc<dyn Store> = Arc::new(MemoryStore::default());
    let keyed =
        app_with(store.clone(), entitlements(), LaunchSettings { internal_key: Some(KEY.into()), ..LaunchSettings::permissive() }, demo_service());
    let member = As::member("eve@example.com").headers();
    // Missing or wrong key: refused before any header is read.
    assert_eq!(send_with(&keyed, &member, "GET", "/api/me", None).await.status, StatusCode::UNAUTHORIZED);
    let mut wrong = member.clone();
    wrong.push(("x-bitewise-key".into(), "wrong-key-of-some-length".into()));
    assert_eq!(send_with(&keyed, &wrong, "GET", "/api/me", None).await.status, StatusCode::UNAUTHORIZED);
    let mut right = member.clone();
    right.push(("x-bitewise-key".into(), KEY.into()));
    assert_eq!(send_with(&keyed, &right, "GET", "/api/me", None).await.json["tier"], "member");
    // With the key but no identity: a guest keyed by IP.
    let me = send_with(&keyed, &[("x-bitewise-key".into(), KEY.into())], "GET", "/api/me", None).await.json;
    assert_eq!(me["tier"], "guest");

    // No key configured (local dev): headers are trusted as-is.
    let open = app(store, entitlements());
    assert_eq!(send_with(&open, &member, "GET", "/api/me", None).await.json["tier"], "member");
    // Malformed headers fall back to a guest.
    let junk = vec![("x-bitewise-user".to_string(), "%%%not-base64".to_string()), ("x-bitewise-guest".to_string(), "not-a-uuid".to_string())];
    assert_eq!(send_with(&open, &junk, "GET", "/api/me", None).await.json["tier"], "guest");
}

#[tokio::test]
async fn dev_sign_in_users_count_only_when_the_backend_allows_dev_login() {
    let dev = As::Member { sub: "dev:dee@example.com".into(), email: "dee@example.com".into(), guest: Some(uuid::Uuid::new_v4().to_string()) };
    let strict = app(Arc::new(MemoryStore::default()), entitlements());
    let me = send(&strict, &dev, "GET", "/api/me", None).await.json;
    assert_eq!(me["tier"], "guest", "a dev:* user without BITEWISE_DEV_LOGIN is treated as a guest");
    assert_eq!(me["user"], Value::Null);
    let r = send(&strict, &dev, "POST", "/api/auth/session", Some(json!({}))).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED, "no account is created");
    // Real (Google) subjects are unaffected.
    assert_eq!(send(&strict, &As::member("gee@example.com"), "GET", "/api/me", None).await.json["tier"], "member");

    let dev_ok = app_with(
        Arc::new(MemoryStore::default()),
        entitlements(),
        LaunchSettings { dev_login: true, ..LaunchSettings::permissive() },
        demo_service(),
    );
    let me = send(&dev_ok, &dev, "GET", "/api/me", None).await.json;
    assert_eq!(me["tier"], "member");
    assert_eq!(me["user"]["email"], "dee@example.com");
}

#[tokio::test]
async fn health_is_minimal() {
    let app = app(Arc::new(MemoryStore::default()), entitlements());
    let h = send(&app, &As::Nobody, "GET", "/api/health", None).await;
    assert_eq!(h.json, json!({"status": "ok", "demo": true}));
}

// ---------- quotas ----------

#[tokio::test]
async fn guest_gets_one_week_then_must_sign_in() {
    for (label, store) in stores().await {
        let app = app(store, entitlements());
        let guest = As::guest();
        let first = send(&app, &guest, "POST", "/api/week", Some(week_body())).await;
        assert_eq!(first.status, StatusCode::OK, "{label}: {}", first.json);
        let second = send(&app, &guest, "POST", "/api/week/stream", Some(week_body())).await;
        assert_eq!(second.status, StatusCode::FORBIDDEN, "{label}");
        let e = &second.json["error"];
        assert_eq!(e["code"], "sign_in_required");
        assert_eq!(e["quota"], json!({"kind": "week", "limit": 1, "used": 1, "window": "lifetime", "resets_at": null}));
        assert!(e.get("feature").is_none());
        let me = send(&app, &guest, "GET", "/api/me", None).await.json;
        assert_eq!(quota(&me, "week")["remaining"], 0, "{label}");
        // Callers without any identity are guests keyed by IP.
        let nobody = As::Ip("198.51.100.7");
        assert_eq!(send(&app, &nobody, "POST", "/api/week", Some(week_body())).await.status, StatusCode::OK);
        assert_eq!(send(&app, &nobody, "POST", "/api/week", Some(week_body())).await.status, StatusCode::FORBIDDEN, "{label}");
    }
}

#[tokio::test]
async fn member_quota_is_a_rolling_window_with_a_reset_date() {
    for (label, store) in stores().await {
        let app = app(store, entitlements());
        let m = As::member("mo@example.com");
        for i in 0..4 {
            let r = send(&app, &m, "POST", "/api/week", Some(week_body())).await;
            assert_eq!(r.status, StatusCode::OK, "{label} week {i}");
        }
        let r = send(&app, &m, "POST", "/api/week", Some(week_body())).await;
        assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{label}");
        let e = &r.json["error"];
        assert_eq!(e["code"], "quota_exceeded");
        assert_eq!(e["quota"]["window"], "30d");
        assert_eq!(e["quota"]["used"], 4);
        assert!(e["quota"]["resets_at"].is_string());
        let msg = e["message"].as_str().unwrap();
        assert!(msg.starts_with("You've used your 4 weeks for now. More on "), "{msg}");
        // Admins have no quota.
        let admin = As::admin();
        for _ in 0..5 {
            assert_eq!(send(&app, &admin, "POST", "/api/week", Some(week_body())).await.status, StatusCode::OK, "{label}");
        }
        assert_eq!(used(&app, &admin, "week").await, 5);
    }
}

#[tokio::test]
async fn parallel_weeks_with_one_unit_left_admit_exactly_one() {
    for (label, store) in stores().await {
        let app = app(store, entitlements());
        let m = As::member("racer@example.com");
        for _ in 0..3 {
            assert_eq!(send(&app, &m, "POST", "/api/week", Some(week_body())).await.status, StatusCode::OK);
        }
        let calls = (0..5).map(|_| {
            let app = app.clone();
            let m = m.clone();
            tokio::spawn(async move { send(&app, &m, "POST", "/api/week", Some(week_body())).await.status })
        });
        let statuses: Vec<StatusCode> = futures::future::join_all(calls).await.into_iter().map(|r| r.unwrap()).collect();
        assert_eq!(statuses.iter().filter(|s| **s == StatusCode::OK).count(), 1, "{label}: {statuses:?}");
        assert_eq!(statuses.iter().filter(|s| **s == StatusCode::TOO_MANY_REQUESTS).count(), 4, "{label}");
        assert_eq!(used(&app, &m, "week").await, 4);
    }
}

#[tokio::test]
async fn failed_timed_out_and_cancelled_work_gives_the_quota_back() {
    for (label, store) in stores().await {
        let m = As::member("unlucky@example.com");
        // Generation fails.
        let broken = app_with(store.clone(), entitlements(), LaunchSettings::permissive(), failing(Duration::ZERO, false));
        let r = send(&broken, &m, "POST", "/api/week", Some(week_body())).await;
        assert_eq!(r.status, StatusCode::BAD_GATEWAY, "{label}: {}", r.json);
        assert!(!String::from_utf8_lossy(&r.raw).contains("upstream said no"));
        assert_eq!(send(&broken, &m, "POST", "/api/menu", Some(menu_body())).await.status, StatusCode::BAD_GATEWAY);
        assert_eq!(used(&broken, &m, "week").await, 0, "{label}");
        assert_eq!(used(&broken, &m, "dish").await, 0, "{label}");

        // Every dish rejected: a plain-language message, details only in logs.
        let picky = app_with(store.clone(), entitlements(), LaunchSettings::permissive(), failing(Duration::ZERO, true));
        let r = send(&picky, &m, "POST", "/api/menu", Some(menu_body())).await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(r.json["error"]["code"], "no_acceptable_recipe");
        assert_eq!(r.json["error"]["message"], "We couldn't find a dish that fits. Try loosening a filter.");
        assert_eq!(used(&picky, &m, "dish").await, 0, "{label}");

        // Deadline passes.
        let slow = app_with(
            store.clone(),
            entitlements(),
            LaunchSettings { week_deadline: Duration::from_millis(50), ..LaunchSettings::permissive() },
            failing(Duration::from_secs(5), false),
        );
        let r = send(&slow, &m, "POST", "/api/week", Some(week_body())).await;
        assert_eq!(r.status, StatusCode::GATEWAY_TIMEOUT);
        assert_eq!(used(&slow, &m, "week").await, 0, "{label}");

        // The client disconnects mid-stream.
        let slow = app_with(store.clone(), entitlements(), LaunchSettings::permissive(), failing(Duration::from_secs(5), false));
        let req = axum::http::Request::builder()
            .method("POST")
            .uri("/api/week/stream")
            .header("content-type", "application/json")
            .header("x-bitewise-user", bitewise_backend::api::identity::user_header("google:unlucky@example.com", "unlucky@example.com"))
            .body(axum::body::Body::from(week_body().to_string()))
            .unwrap();
        let res = tower::ServiceExt::oneshot(slow.clone(), req).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(used(&slow, &m, "week").await, 1, "{label}: reserved while running");
        drop(res);
        let mut freed = false;
        for _ in 0..50 {
            tokio::time::sleep(Duration::from_millis(20)).await;
            if used(&slow, &m, "week").await == 0 {
                freed = true;
                break;
            }
        }
        assert!(freed, "{label}: cancelled stream released its reservation");
    }
}

#[tokio::test]
async fn guest_weeks_are_also_limited_per_ip() {
    for (label, store) in stores().await {
        let app = app(store, EntitlementSettings { guest_weeks_per_ip: 2, ..entitlements() });
        let headers = |g: &As, ip: &str| {
            let mut h = g.headers();
            h.push(("x-bitewise-client-ip".into(), ip.into()));
            h
        };
        for _ in 0..2 {
            let r = send_with(&app, &headers(&As::guest(), "203.0.113.5"), "POST", "/api/week", Some(week_body())).await;
            assert_eq!(r.status, StatusCode::OK, "{label}");
        }
        let r = send_with(&app, &headers(&As::guest(), "203.0.113.5"), "POST", "/api/week", Some(week_body())).await;
        assert_eq!(r.status, StatusCode::FORBIDDEN, "{label}");
        assert_eq!(r.json["error"]["code"], "sign_in_required");
        assert_eq!(r.json["error"]["quota"]["window"], "30d");
        assert_eq!(r.json["error"]["quota"]["limit"], 2);
        let r = send_with(&app, &headers(&As::guest(), "203.0.113.6"), "POST", "/api/week", Some(week_body())).await;
        assert_eq!(r.status, StatusCode::OK, "{label}: another network is unaffected");
        // IPv6 visitors are counted by /64.
        for _ in 0..2 {
            let r = send_with(&app, &headers(&As::guest(), "2001:db8:7:7::1"), "POST", "/api/week", Some(week_body())).await;
            assert_eq!(r.status, StatusCode::OK, "{label}");
        }
        let r = send_with(&app, &headers(&As::guest(), "2001:db8:7:7:ffff::2"), "POST", "/api/week", Some(week_body())).await;
        assert_eq!(r.status, StatusCode::FORBIDDEN, "{label}: same /64");
        // Without a proxy-supplied IP (only the TCP peer, i.e. the proxy), guests are not lumped together.
        for _ in 0..3 {
            let r = send(&app, &As::guest(), "POST", "/api/week", Some(week_body())).await;
            assert_eq!(r.status, StatusCode::OK, "{label}: no client IP, no per-IP limit");
        }
        // Members are not limited by IP.
        let r = send_with(&app, &headers(&As::member("ip@example.com"), "203.0.113.5"), "POST", "/api/week", Some(week_body())).await;
        assert_eq!(r.status, StatusCode::OK, "{label}");
    }
}

// ---------- feature locks ----------

#[tokio::test]
async fn default_guests_can_customise_everything_but_macros() {
    let app = app(Arc::new(MemoryStore::default()), entitlements());
    let g = As::guest();
    let body = json!({
        "preferences": {"ingredients": ["paneer", "rice", "oats", "banana", "spinach"], "servings": 2, "max_cook_minutes": 40, "cuisines": ["indian"]},
        "daily_targets": {"calories": 2300, "protein_g": 130, "carbs_g": 260, "fat_g": 70},
        "meal_slots": ["breakfast", "lunch", "snack", "dinner"],
        "request": "more south indian dishes",
    });
    let r = send(&app, &g, "POST", "/api/week", Some(body)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);
    assert_eq!(r.json["locked"], json!(["macros"]));
    let recipe = recipes_of_week(&r.json)[0].clone();
    let id = recipe["id"].as_str().unwrap().to_string();
    let ing = recipe["ingredients"][0]["name"].as_str().unwrap().to_string();
    let subs = send(
        &app,
        &g,
        "POST",
        &format!("/api/recipes/{id}/substitutions"),
        Some(json!({"preferences": prefs(), "recipe": recipe, "ingredient": ing})),
    )
    .await;
    assert_eq!(subs.status, StatusCode::OK, "{}", subs.json);
    for o in subs.json["options"].as_array().unwrap() {
        assert!(o["per_serving_after"].is_null() && o["calories_change_per_serving"].is_null() && o["protein_change_per_serving"].is_null());
    }
}

#[tokio::test]
async fn locked_features_ask_guests_to_sign_in() {
    let store = Arc::new(MemoryStore::default());
    let app = app(store.clone(), locked_guest());
    let g = As::guest();
    let mut cases = vec![];
    let mut b = week_body();
    b["daily_targets"]["calories"] = json!(2200);
    cases.push((b, "custom_targets"));
    let mut b = week_body();
    b["meal_slots"] = json!(["breakfast", "lunch", "snack", "dinner"]);
    cases.push((b, "max_slots"));
    let mut b = week_body();
    b["preferences"]["cuisines"] = json!(["asian"]);
    cases.push((b, "cuisines"));
    let mut b = week_body();
    b["preferences"]["cuisine"] = json!("indian");
    cases.push((b, "cuisines"));
    let mut b = week_body();
    b["request"] = json!("rajma on sunday");
    cases.push((b, "special_requests"));
    for (body, feature) in cases {
        let r = send(&app, &g, "POST", "/api/week/stream", Some(body)).await;
        assert_eq!(r.status, StatusCode::FORBIDDEN, "{feature}");
        assert_eq!(r.json["error"]["code"], "sign_in_required");
        assert_eq!(r.json["error"]["feature"], feature);
        assert!(r.json["error"].get("quota").is_none());
    }
    assert_eq!(used(&app, &g, "week").await, 0, "locks don't use quota");
    let locked_events = store.events().iter().filter(|e| e.name == "feature_locked").count();
    assert_eq!(locked_events, 5);

    // Preset targets are fine; other single-dish targets are replaced by the preset's numbers.
    let r = send(&app, &g, "POST", "/api/week", Some(week_body())).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);
    let mut dish = menu_body();
    dish["preferences"]["targets"] = json!({"calories": 1234, "protein_g": 99});
    assert_eq!(send(&app, &g, "POST", "/api/menu", Some(dish)).await.status, StatusCode::OK);
    let mut dish = menu_body();
    dish["request"] = json!("something with paneer");
    assert_eq!(send(&app, &g, "POST", "/api/menu", Some(dish)).await.json["error"]["feature"], "special_requests");

    let recipe = recipes_of_week(&r.json)[0].clone();
    let id = recipe["id"].as_str().unwrap().to_string();
    let ing = recipe["ingredients"][0]["name"].as_str().unwrap().to_string();
    let subs = send(
        &app,
        &g,
        "POST",
        &format!("/api/recipes/{id}/substitutions"),
        Some(json!({"preferences": prefs(), "recipe": recipe, "ingredient": ing})),
    )
    .await;
    assert_eq!(subs.json["error"]["feature"], "ingredient_swaps");
    let swap = json!({"preferences": prefs(), "recipe": recipe, "ingredient": ing, "replacement": {"name": "tofu", "quantity": 100, "unit": "g"}});
    assert_eq!(send(&app, &g, "POST", &format!("/api/recipes/{id}/swap"), Some(swap)).await.json["error"]["feature"], "ingredient_swaps");
    let plan_id = r.json["id"].as_str().unwrap();
    let ms = json!({"plan_id": plan_id, "day": 0, "slot": "lunch", "request": "paneer please"});
    assert_eq!(send(&app, &g, "POST", "/api/week/meals/swap", Some(ms)).await.json["error"]["feature"], "special_requests");

    // Members are never locked.
    let mut b = week_body();
    b["request"] = json!("rajma on sunday");
    b["meal_slots"] = json!(["breakfast", "lunch", "snack", "dinner"]);
    assert_eq!(send(&app, &As::member("free@example.com"), "POST", "/api/week", Some(b)).await.status, StatusCode::OK);
}

// ---------- views ----------

#[tokio::test]
async fn guests_get_no_macros_and_nobody_gets_the_source() {
    let app = app(Arc::new(MemoryStore::default()), entitlements());
    let g = As::guest();
    let week = send(&app, &g, "POST", "/api/week", Some(week_body())).await.json;
    assert_eq!(week["locked"], json!(["macros"]));
    assert!(!has_key(&week, "source"));
    for r in recipes_of_week(&week) {
        assert!(r["nutrition"].is_null() && r["target_check"].is_null(), "{}", r["name"]);
        assert_eq!(r["match_reasons"], json!([]), "reasons can quote macros: {}", r["name"]);
    }
    assert!(week["daily_targets"]["calories"].is_number(), "the person's own targets stay visible");
    let menu = send(&app, &g, "POST", "/api/menu", Some(menu_body())).await.json;
    assert_eq!(menu["locked"], json!(["macros"]));
    assert!(!has_key(&menu, "source"));
    assert!(menu["recipes"].as_array().unwrap().iter().all(|r| r["nutrition"].is_null() && r["match_reasons"] == json!([])));
    let id = menu["recipes"][0]["id"].as_str().unwrap().to_string();
    let regen = send(&app, &g, "POST", &format!("/api/recipes/{id}/regenerate"), Some(menu_body())).await.json;
    assert!(regen["nutrition"].is_null() && !has_key(&regen, "source"));

    let m = As::member("macro@example.com");
    let week = send(&app, &m, "POST", "/api/week", Some(week_body())).await.json;
    assert_eq!(week["locked"], json!([]));
    assert!(!has_key(&week, "source"));
    assert!(recipes_of_week(&week).iter().all(|r| r["nutrition"]["per_serving"]["calories"].is_number()));
    assert!(recipes_of_week(&week).iter().any(|r| r["match_reasons"].as_array().is_some_and(|a| !a.is_empty())), "members keep reasons");
    let menu = send(&app, &m, "POST", "/api/menu", Some(menu_body())).await.json;
    assert_eq!(menu["locked"], json!([]));
    let recipe = menu["recipes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["ingredients"].as_array().unwrap().iter().any(|i| i["name"] == "paneer"))
        .unwrap()
        .clone();
    let id = recipe["id"].as_str().unwrap().to_string();
    let subs = send(
        &app,
        &m,
        "POST",
        &format!("/api/recipes/{id}/substitutions"),
        Some(json!({"preferences": menu_body()["preferences"], "recipe": recipe, "ingredient": "paneer"})),
    )
    .await;
    assert_eq!(subs.status, StatusCode::OK, "{}", subs.json);
    assert!(subs.json["options"].as_array().unwrap().iter().any(|o| o["per_serving_after"].is_object()));
    let opt = subs.json["options"][0].clone();
    let swap = json!({"preferences": menu_body()["preferences"], "recipe": recipe, "ingredient": "paneer", "replacement": {"name": opt["name"], "quantity": opt["quantity"], "unit": opt["unit"]}});
    let swapped = send(&app, &m, "POST", &format!("/api/recipes/{id}/swap"), Some(swap)).await;
    assert_eq!(swapped.status, StatusCode::OK, "{}", swapped.json);
    assert!(swapped.json["nutrition"].is_object() && !has_key(&swapped.json, "source"));
}

#[tokio::test]
async fn unreadable_bodies_get_a_plain_message() {
    let app = app(Arc::new(MemoryStore::default()), entitlements());
    let r = send_with(&app, &[], "POST", "/api/menu", None).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert_eq!(r.json["error"], json!({"code": "invalid_json", "message": "The request couldn't be read."}));
    let r = send(&app, &As::guest(), "POST", "/api/week", Some(json!({"meal_slots": "nope"}))).await;
    assert_eq!(r.json["error"]["message"], "The request couldn't be read.");
}

// ---------- stored plans ----------

#[tokio::test]
async fn plans_belong_to_their_owner_and_swaps_use_the_stored_plan() {
    for (label, store) in stores().await {
        let app = app(store, entitlements());
        let (a, b) = (As::guest(), As::guest());
        let mut body = week_body();
        body["request"] = json!("rajma chawal on sunday");
        let plan = send(&app, &a, "POST", "/api/week", Some(body)).await.json;
        let id = plan["id"].as_str().unwrap().to_string();

        let mine = send(&app, &a, "GET", &format!("/api/plans/{id}"), None).await;
        assert_eq!(mine.status, StatusCode::OK, "{label}");
        assert_eq!(mine.json["plan"]["id"], id.as_str());
        assert_eq!(mine.json["preferences"]["diet"], "vegetarian");
        assert_eq!(mine.json["request"], "rajma chawal on sunday");
        assert!(!has_key(&mine.json, "source"));
        assert_eq!(send(&app, &a, "GET", "/api/plans/latest", None).await.json["plan"]["id"], id.as_str(), "{label}");
        for path in [format!("/api/plans/{id}"), "/api/plans/latest".to_string(), "/api/plans/unknown".to_string()] {
            let r = send(&app, &b, "GET", &path, None).await;
            assert_eq!(r.status, StatusCode::NOT_FOUND, "{label} {path}");
            assert_eq!(r.json["error"]["code"], "not_found");
        }
        let swap = |day: Value| json!({"plan_id": id, "day": day, "slot": "dinner"});
        assert_eq!(send(&app, &b, "POST", "/api/week/meals/swap", Some(swap(json!(2)))).await.status, StatusCode::NOT_FOUND, "{label}");
        let r = send(&app, &a, "POST", "/api/week/meals/swap", Some(json!({"day": 2, "slot": "dinner"}))).await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(r.json["error"]["fields"][0]["field"], "plan_id");
        assert_eq!(send(&app, &a, "POST", "/api/week/meals/swap", Some(swap(json!(9)))).await.json["error"]["fields"][0]["field"], "day");
        let r = send(&app, &a, "POST", "/api/week/meals/swap", Some(json!({"plan_id": id, "day": 2, "slot": "breakfast"}))).await;
        assert_eq!(r.json["error"]["fields"][0]["field"], "slot");

        let before = plan["days"][2]["meals"][2]["recipe"]["name"].clone();
        let r = send(&app, &a, "POST", "/api/week/meals/swap", Some(swap(json!(2)))).await;
        assert_eq!(r.status, StatusCode::OK, "{label}: {}", r.json);
        assert_eq!(r.json["slot"], "dinner");
        assert!(r.json["recipe"]["nutrition"].is_null() && !has_key(&r.json, "source"));
        assert_ne!(r.json["recipe"]["name"], before);
        let stored = send(&app, &a, "GET", &format!("/api/plans/{id}"), None).await.json;
        assert_eq!(stored["plan"]["days"][2]["meals"][2]["recipe"]["name"], r.json["recipe"]["name"], "{label}: swap persisted");
        assert_eq!(used(&app, &a, "meal_swap").await, 1);
    }
}

/// Delegates to a real store but pauses after every plan load, so two
/// read-modify-write sequences on one plan interleave unless serialised.
struct SlowPlanReads(Arc<dyn Store>);

#[async_trait]
impl Store for SlowPlanReads {
    async fn upsert_guest(&self, id: uuid::Uuid, now: DateTime<Utc>) -> StoreResult<bool> {
        self.0.upsert_guest(id, now).await
    }
    async fn upsert_user(&self, c: &UserClaims, now: DateTime<Utc>) -> StoreResult<(uuid::Uuid, bool)> {
        self.0.upsert_user(c, now).await
    }
    async fn link_guest(&self, g: uuid::Uuid, u: uuid::Uuid, now: DateTime<Utc>) -> StoreResult<u64> {
        self.0.link_guest(g, u, now).await
    }
    async fn reserve(&self, specs: &[ReserveSpec], now: DateTime<Utc>) -> Result<Vec<i64>, ReserveError> {
        self.0.reserve(specs, now).await
    }
    async fn complete(&self, ids: &[i64], plan_id: Option<&str>) -> StoreResult<()> {
        self.0.complete(ids, plan_id).await
    }
    async fn release(&self, ids: &[i64]) -> StoreResult<()> {
        self.0.release(ids).await
    }
    async fn usage(
        &self,
        subject: &str,
        kind: QuotaKind,
        since: Option<DateTime<Utc>>,
        now: DateTime<Utc>,
    ) -> StoreResult<(u32, Option<DateTime<Utc>>)> {
        self.0.usage(subject, kind, since, now).await
    }
    async fn save_plan(&self, plan: &StoredPlan) -> StoreResult<()> {
        self.0.save_plan(plan).await
    }
    async fn plan(&self, id: &str) -> StoreResult<Option<StoredPlan>> {
        let p = self.0.plan(id).await;
        tokio::time::sleep(Duration::from_millis(100)).await;
        p
    }
    async fn latest_plan(&self, user: Option<uuid::Uuid>, guest: Option<uuid::Uuid>) -> StoreResult<Option<StoredPlan>> {
        self.0.latest_plan(user, guest).await
    }
    async fn list_plans(
        &self,
        u: Option<uuid::Uuid>,
        g: Option<uuid::Uuid>,
        limit: u32,
        before: Option<&PlanCursor>,
    ) -> StoreResult<Vec<PlanSummary>> {
        self.0.list_plans(u, g, limit, before).await
    }
    async fn delete_plan(&self, id: &str, u: Option<uuid::Uuid>, g: Option<uuid::Uuid>) -> StoreResult<bool> {
        self.0.delete_plan(id, u, g).await
    }
    async fn saved_recipes(&self, u: uuid::Uuid, limit: u32) -> StoreResult<Vec<SavedRecipe>> {
        self.0.saved_recipes(u, limit).await
    }
    async fn save_recipes(&self, u: uuid::Uuid, items: &[SavedRecipe], cap: u32) -> StoreResult<u32> {
        self.0.save_recipes(u, items, cap).await
    }
    async fn delete_saved(&self, u: uuid::Uuid, recipe_id: &str) -> StoreResult<bool> {
        self.0.delete_saved(u, recipe_id).await
    }
    async fn count_saved(&self, u: uuid::Uuid) -> StoreResult<u32> {
        self.0.count_saved(u).await
    }
    async fn record_event(&self, e: NewEvent) -> StoreResult<()> {
        self.0.record_event(e).await
    }
    async fn add_feedback(&self, f: NewFeedback) -> StoreResult<i64> {
        self.0.add_feedback(f).await
    }
    async fn feedback(&self, limit: u32, before: Option<i64>) -> StoreResult<Vec<FeedbackItem>> {
        self.0.feedback(limit, before).await
    }
    async fn summary(&self, days: u32, now: DateTime<Utc>) -> StoreResult<AdminSummary> {
        self.0.summary(days, now).await
    }
    async fn purge_expired(&self, now: DateTime<Utc>) -> StoreResult<PurgeCounts> {
        self.0.purge_expired(now).await
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_swaps_on_one_plan_all_persist() {
    for (label, store) in stores().await {
        let app = app(Arc::new(SlowPlanReads(store)), entitlements());
        let m = As::member("swapper@example.com");
        let plan = send(&app, &m, "POST", "/api/week", Some(week_body())).await.json;
        let id = plan["id"].as_str().unwrap().to_string();
        let swap = |day: usize, slot: &str| json!({"plan_id": id, "day": day, "slot": slot});
        let (a, b) = tokio::join!(
            send(&app, &m, "POST", "/api/week/meals/swap", Some(swap(1, "dinner"))),
            send(&app, &m, "POST", "/api/week/meals/swap", Some(swap(3, "lunch"))),
        );
        assert_eq!(a.status, StatusCode::OK, "{label}: {}", a.json);
        assert_eq!(b.status, StatusCode::OK, "{label}: {}", b.json);
        let stored = send(&app, &m, "GET", &format!("/api/plans/{id}"), None).await.json;
        let cell = |day: usize, slot: &str| {
            stored["plan"]["days"][day]["meals"].as_array().unwrap().iter().find(|x| x["slot"] == slot).unwrap()["recipe"]["name"].clone()
        };
        assert_eq!(cell(1, "dinner"), a.json["recipe"]["name"], "{label}: first swap persisted");
        assert_eq!(cell(3, "lunch"), b.json["recipe"]["name"], "{label}: second swap persisted");
    }
}

#[tokio::test]
async fn signing_in_claims_the_guest_week_and_reveals_macros() {
    for (label, store) in stores().await {
        let app = app(store, entitlements());
        let guest = uuid::Uuid::new_v4().to_string();
        let as_guest = As::Guest(guest.clone());
        let plan = send(&app, &as_guest, "POST", "/api/week", Some(week_body())).await.json;
        assert!(recipes_of_week(&plan)[0]["nutrition"].is_null());

        let member = As::Member { sub: "google:new@example.com".into(), email: "new@example.com".into(), guest: Some(guest.clone()) };
        let r = send(&app, &member, "POST", "/api/auth/session", Some(json!({}))).await;
        assert_eq!(r.status, StatusCode::OK, "{label}: {}", r.json);
        assert_eq!(r.json["tier"], "member");
        assert_eq!(r.json["user"]["email"], "new@example.com");
        let latest = send(&app, &member, "GET", "/api/plans/latest", None).await.json;
        assert_eq!(latest["plan"]["id"], plan["id"], "{label}");
        assert_eq!(latest["plan"]["locked"], json!([]));
        assert!(recipes_of_week(&latest["plan"]).iter().all(|r| r["nutrition"]["per_serving"].is_object()), "{label}");
        assert_eq!(send(&app, &as_guest, "GET", "/api/plans/latest", None).await.status, StatusCode::NOT_FOUND, "{label}");
        // The member can keep swapping in the claimed plan.
        let swap = json!({"plan_id": plan["id"], "day": 0, "slot": "lunch"});
        assert_eq!(send(&app, &member, "POST", "/api/week/meals/swap", Some(swap)).await.status, StatusCode::OK, "{label}");

        let again = send(&app, &member, "POST", "/api/auth/session", Some(json!({}))).await;
        assert_eq!(again.status, StatusCode::OK);
        assert_eq!(send(&app, &As::guest(), "POST", "/api/auth/session", Some(json!({}))).await.status, StatusCode::UNAUTHORIZED);

        let admin = As::admin();
        let summary = send(&app, &admin, "GET", "/api/admin/summary?days=7", None).await.json;
        // The admin's first request also counts as a sign-up; the 401 call above came from a second guest.
        assert_eq!(summary["events_by_name"]["sign_up"], 2, "{label}: {summary}");
        assert_eq!(summary["events_by_name"]["sign_in"], 1, "{label}");
        assert_eq!(summary["events_by_name"]["guest_first_seen"], 2, "{label}");
        assert_eq!(summary["events_by_name"]["week_generated"], 1, "{label}");
        assert_eq!(summary["events_by_name"]["meal_swap"], 1, "{label}");
    }
}

// ---------- events, feedback, admin ----------

#[tokio::test]
async fn client_events_are_allowlisted_validated_and_rate_limited() {
    let store = Arc::new(MemoryStore::default());
    let app = app(store.clone(), entitlements());
    let g = As::guest();
    let ok =
        send(&app, &g, "POST", "/api/events", Some(json!({"name": "page_view", "props": {"tab": "week", "n": 2, "first": true}, "path": "/plan"})))
            .await;
    assert_eq!(ok.status, StatusCode::NO_CONTENT);
    let pv = store.events().into_iter().find(|e| e.name == "page_view").unwrap();
    assert_eq!(pv.props, json!({"tab": "week", "n": 2, "first": true, "path": "/plan"}));
    assert!(pv.guest_id.is_some());
    for bad in [
        json!({"name": "sign_up"}),
        json!({"name": "made_up"}),
        json!({"name": "page_view", "props": {"nested": {"a": 1}}}),
        json!({"name": "page_view", "props": {"list": [1]}}),
        json!({"name": "page_view", "props": {"big": "x".repeat(1100)}}),
        json!({"name": "page_view", "props": "text"}),
        json!({"name": "pay_interest", "props": {"answer": "maybe"}}),
    ] {
        assert_eq!(send(&app, &g, "POST", "/api/events", Some(bad.clone())).await.status, StatusCode::BAD_REQUEST, "{bad}");
    }
    for name in ["plans_open", "plan_reopen", "plan_delete", "saved_open"] {
        assert_eq!(send(&app, &g, "POST", "/api/events", Some(json!({"name": name}))).await.status, StatusCode::NO_CONTENT, "{name}");
    }
    for name in ["recipe_saved", "recipe_unsaved", "saved_import"] {
        assert_eq!(send(&app, &g, "POST", "/api/events", Some(json!({"name": name}))).await.status, StatusCode::BAD_REQUEST, "server-only {name}");
    }
    let yes = json!({"name": "pay_interest", "props": {"answer": "yes", "offer": "₹99 for 3 weeks"}});
    assert_eq!(send(&app, &g, "POST", "/api/events", Some(yes)).await.status, StatusCode::NO_CONTENT);
    for _ in 0..114 {
        assert_eq!(send(&app, &g, "POST", "/api/events", Some(json!({"name": "tab_view"}))).await.status, StatusCode::NO_CONTENT);
    }
    let r = send(&app, &g, "POST", "/api/events", Some(json!({"name": "tab_view"}))).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(r.json["error"]["code"], "too_many_requests");
    assert_eq!(
        send(&app, &As::guest(), "POST", "/api/events", Some(json!({"name": "tab_view"}))).await.status,
        StatusCode::NO_CONTENT,
        "per subject"
    );
}

#[tokio::test]
async fn feedback_is_validated_rate_limited_and_listed_for_admins() {
    for (label, store) in stores().await {
        let app = app(store, entitlements());
        let m = As::member("fan@example.com");
        let good = json!({"rating": 5, "category": "idea", "message": "  Love the grocery list\nMore dals please ", "contact": "fan@example.com", "page": "/", "plan_id": "p1"});
        let r = send(&app, &m, "POST", "/api/feedback", Some(good.clone())).await;
        assert_eq!(r.status, StatusCode::CREATED, "{label}: {}", r.json);
        assert_eq!(r.json, json!({"ok": true}));
        for (bad, field) in [
            (json!({"category": "rant", "message": "x"}), "category"),
            (json!({"category": "bug", "message": "   "}), "message"),
            (json!({"category": "bug", "message": "x".repeat(2001)}), "message"),
            (json!({"category": "bug", "message": "x", "rating": 9}), "rating"),
            (json!({"category": "bug", "message": "x", "contact": "c".repeat(201)}), "contact"),
            (json!({"category": "bug", "message": "x", "page": "p".repeat(201)}), "page"),
        ] {
            let r = send(&app, &m, "POST", "/api/feedback", Some(bad)).await;
            assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{label} {field}");
            assert_eq!(r.json["error"]["fields"][0]["field"], field);
        }
        let g = As::guest();
        for _ in 0..5 {
            assert_eq!(
                send(&app, &g, "POST", "/api/feedback", Some(json!({"category": "bug", "message": "broken"}))).await.status,
                StatusCode::CREATED
            );
        }
        assert_eq!(
            send(&app, &g, "POST", "/api/feedback", Some(json!({"category": "bug", "message": "broken"}))).await.status,
            StatusCode::TOO_MANY_REQUESTS,
            "{label}"
        );

        for who in [As::guest(), m.clone()] {
            for path in ["/api/admin/summary", "/api/admin/feedback"] {
                let r = send(&app, &who, "GET", path, None).await;
                assert_eq!(r.status, StatusCode::NOT_FOUND, "{label} {path}");
            }
        }
        let admin = As::admin();
        let list = send(&app, &admin, "GET", "/api/admin/feedback?limit=3", None).await.json;
        let items = list["items"].as_array().unwrap();
        assert_eq!(items.len(), 3, "{label}");
        assert_eq!(items[0]["who"], "guest");
        assert!(items[0].get("email").is_none());
        let next = list["next_before"].as_i64().unwrap();
        let rest = send(&app, &admin, "GET", &format!("/api/admin/feedback?limit=3&before={next}"), None).await.json;
        let rest = rest["items"].as_array().unwrap();
        assert_eq!(rest.len(), 3, "{label}");
        let mine = rest.last().unwrap();
        assert_eq!(mine["who"], "member");
        assert_eq!(mine["email"], "fan@example.com");
        assert_eq!(mine["message"], "Love the grocery list\nMore dals please");
        assert_eq!(mine["rating"], 5);
        assert_eq!(mine["plan_id"], "p1");

        let s = send(&app, &admin, "GET", "/api/admin/summary?days=500", None).await;
        assert_eq!(s.status, StatusCode::OK);
        assert_eq!(s.json["days"], 90);
        assert_eq!(s.json["daily"].as_array().unwrap().len(), 90);
        for key in ["generated_at", "totals", "funnel", "retention", "pay_interest", "quota_hits_by_kind", "events_by_name"] {
            assert!(s.json.get(key).is_some(), "{key}");
        }
        assert_eq!(s.json["totals"]["feedback"], 6, "{label}");
        assert_eq!(send(&app, &admin, "GET", "/api/admin/summary", None).await.json["days"], 30);
    }
}
