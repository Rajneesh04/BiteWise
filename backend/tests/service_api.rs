use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use bitewise_backend::ai::demo::{template_names, template_names_for, DemoGenerator};
use bitewise_backend::ai::{DraftIngredient, DraftRecipe, DraftSubstitute, GenerationContext, GenerationError, RecipeGenerator};
use bitewise_backend::api::{router, AppState};
use bitewise_backend::nutrition::{NutritionSource, NutritionStatus, StaticNutritionDb, Unit};
use bitewise_backend::recipes::model::{
    AllergenStatus, Cuisine, DietPreference, GenerationMode, GenerationSource, MealSlot, Menu, Preferences, Recipe,
};
use bitewise_backend::recipes::{MenuService, ServiceError};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

fn db() -> Arc<dyn NutritionSource> {
    Arc::new(StaticNutritionDb::builtin())
}

fn demo_service() -> MenuService {
    let db = db();
    MenuService::new(Arc::new(DemoGenerator::new(db.clone())), db)
}

fn prefs(ings: &[&str]) -> Preferences {
    Preferences { ingredients: ings.iter().map(|s| s.to_string()).collect(), ..Default::default() }
}

fn names(m: &Menu) -> Vec<String> {
    m.recipes.iter().map(|r| r.name.clone()).collect()
}

// ---------- scripted generator for business-logic tests ----------

struct FakeGenerator {
    menu: Mutex<Option<Result<Vec<DraftRecipe>, GenerationError>>>,
    singles: Mutex<VecDeque<Result<DraftRecipe, GenerationError>>>,
    subs: Vec<DraftSubstitute>,
}

#[async_trait]
impl RecipeGenerator for FakeGenerator {
    fn source(&self) -> GenerationSource {
        GenerationSource { mode: GenerationMode::Live, provider: "fake".into(), model: "fake-1".into(), prompt_version: None }
    }
    async fn generate_menu(&self, _: &GenerationContext, _: usize) -> Result<Vec<DraftRecipe>, GenerationError> {
        self.menu.lock().unwrap().take().unwrap_or(Ok(vec![]))
    }
    async fn regenerate_recipe(&self, _: &GenerationContext) -> Result<DraftRecipe, GenerationError> {
        self.singles.lock().unwrap().pop_front().unwrap_or(Err(GenerationError::InvalidResponse("exhausted".into())))
    }
    async fn suggest_substitutions(&self, _: &GenerationContext, _: &Recipe, _: &str) -> Result<Vec<DraftSubstitute>, GenerationError> {
        Ok(self.subs.clone())
    }
}

fn draft(name: &str, servings: u32, items: &[(&str, f64, Unit)]) -> DraftRecipe {
    DraftRecipe {
        name: name.into(),
        traditional_name: None,
        description: "d".into(),
        cuisine: "Indian".into(),
        servings,
        prep_minutes: 5,
        cook_minutes: 10,
        ingredients: items.iter().map(|(n, q, u)| DraftIngredient { name: n.to_string(), quantity: *q, unit: *u }).collect(),
        steps: vec!["a".into(), "b".into(), "c".into()],
        match_reasons: vec![],
        substitutions: vec![],
        model_calories_per_serving: None,
    }
}

fn fake(menu: Vec<DraftRecipe>, singles: Vec<DraftRecipe>, subs: Vec<DraftSubstitute>) -> MenuService {
    MenuService::new(
        Arc::new(FakeGenerator { menu: Mutex::new(Some(Ok(menu))), singles: Mutex::new(singles.into_iter().map(Ok).collect()), subs }),
        db(),
    )
}

// ---------- demo generator + service ----------

#[tokio::test]
async fn demo_menu_has_three_distinct_verified_recipes() {
    let s = demo_service();
    let mut p = prefs(&["paneer", "spinach", "rice", "tomatoes", "yogurt"]);
    p.cuisine = Cuisine::Indian;
    let m = s.generate_menu(&p, vec![], 0, 3).await.unwrap();
    assert_eq!(m.recipes.len(), 3);
    assert_eq!(m.source.mode, GenerationMode::Demo);
    let mut n = names(&m);
    n.dedup();
    assert_eq!(n.len(), 3);
    for r in &m.recipes {
        assert_eq!(r.nutrition.status, NutritionStatus::Verified, "{}", r.name);
        assert!(r.steps.len() >= 3 && r.steps.len() <= 5);
        assert!(r.nutrition.per_serving.calories > 0.0);
        assert_eq!(r.servings, 2);
        assert!(!r.match_reasons.is_empty());
    }
}

#[tokio::test]
async fn every_demo_template_is_fully_verifiable() {
    // Each template must resolve against the dataset; otherwise demo macros would be unverified.
    let s = demo_service();
    let mut seen = std::collections::HashSet::new();
    for slot in MealSlot::ALL {
        for cuisine in [Cuisine::Indian, Cuisine::Asian, Cuisine::Mediterranean, Cuisine::Continental] {
            let mut avoid: Vec<String> = vec![];
            for _ in 0..16 {
                let mut p = prefs(&["onion"]);
                p.cuisine = cuisine;
                p.max_cook_minutes = 40;
                let Ok(r) = s.regenerate_recipe_for_slot(&p, Some(slot), avoid.clone(), 0, None).await else { break };
                assert_eq!(r.nutrition.status, NutritionStatus::Verified, "{}", r.name);
                assert!(template_names_for(slot).contains(&r.name.as_str()), "{} is not a {slot:?} template", r.name);
                avoid.push(r.name.clone());
                seen.insert(r.name);
            }
        }
    }
    assert_eq!(seen.len(), template_names().len(), "all templates reachable and valid");
}

#[tokio::test]
async fn allergies_and_diet_are_strictly_excluded() {
    let s = demo_service();
    let mut p = prefs(&["paneer", "spinach", "peanuts", "tofu", "rice", "eggs"]);
    p.allergies = vec!["dairy".into(), "peanuts".into(), "soy".into()];
    p.diet = DietPreference::Vegan;
    p.max_cook_minutes = 40;
    for variation in 0..5 {
        let m = s.generate_menu(&p, vec![], variation, 3).await.unwrap();
        for r in &m.recipes {
            for i in &r.ingredients {
                let rec = StaticNutritionDb::builtin();
                let rec = rec.lookup(&i.name).unwrap();
                assert!(
                    rec.allergens.iter().all(|a| !matches!(
                        a,
                        bitewise_backend::nutrition::Allergen::Dairy
                            | bitewise_backend::nutrition::Allergen::Peanut
                            | bitewise_backend::nutrition::Allergen::Soy
                    )),
                    "{} in {}",
                    i.name,
                    r.name
                );
                assert!(rec.allows_diet(bitewise_backend::nutrition::DietClass::Vegan), "{} not vegan", i.name);
            }
            assert_eq!(r.safety.allergen_status, AllergenStatus::NoConflictsFound);
            // Substitution hints must not reintroduce allergens either.
            for h in &r.substitutions {
                assert!(!["tofu", "paneer", "ghee", "greek yogurt", "yogurt", "peanut butter"].contains(&h.alternative.as_str()), "{h:?}");
            }
        }
    }
}

#[tokio::test]
async fn regenerating_avoids_kept_recipes() {
    let s = demo_service();
    let p = prefs(&["chickpeas", "tomatoes", "onion", "cucumber"]);
    let m = s.generate_menu(&p, vec![], 1, 3).await.unwrap();
    let keep = names(&m);
    let r = s.regenerate_recipe(&p, keep.clone(), 2).await.unwrap();
    assert!(!keep.contains(&r.name), "{} repeats", r.name);
}

#[tokio::test]
async fn another_menu_differs_from_current() {
    let s = demo_service();
    let mut p = prefs(&["chickpeas", "tomatoes", "onion"]);
    p.max_cook_minutes = 40;
    let first = s.generate_menu(&p, vec![], 0, 3).await.unwrap();
    let second = s.generate_menu(&p, names(&first), 1, 3).await.unwrap();
    for n in names(&second) {
        assert!(!names(&first).contains(&n));
    }
}

#[tokio::test]
async fn unsafe_generated_recipe_is_replaced_not_returned() {
    let peanut = draft("Peanut Peril", 2, &[("peanut butter", 30.0, Unit::G), ("rice", 100.0, Unit::G)]);
    let ok1 = draft("Safe One", 2, &[("rice", 120.0, Unit::G), ("spinach", 100.0, Unit::G)]);
    let ok2 = draft("Safe Two", 2, &[("red lentils", 120.0, Unit::G)]);
    let ok3 = draft("Safe Three", 2, &[("chickpeas", 200.0, Unit::G)]);
    let s = fake(vec![peanut, ok1, ok2], vec![ok3], vec![]);
    let mut p = prefs(&["rice"]);
    p.allergies = vec!["peanut".into()];
    let m = s.generate_menu(&p, vec![], 0, 3).await.unwrap();
    assert_eq!(names(&m), vec!["Safe One", "Safe Two", "Safe Three"]);
}

#[tokio::test]
async fn reports_fewer_recipes_with_warning_when_replacements_fail() {
    let s = fake(vec![draft("Only", 2, &[("rice", 100.0, Unit::G)])], vec![], vec![]);
    let m = s.generate_menu(&prefs(&["rice"]), vec![], 0, 3).await.unwrap();
    assert_eq!(m.recipes.len(), 1);
    assert!(m.warnings.iter().any(|w| w.contains("Only 1 recipe")));
}

#[tokio::test]
async fn too_slow_recipe_is_rejected() {
    let mut slow = draft("Slow Stew", 2, &[("rice", 100.0, Unit::G)]);
    slow.cook_minutes = 90;
    let s = fake(vec![slow], vec![], vec![]);
    let mut p = prefs(&["rice"]);
    p.max_cook_minutes = 20;
    assert!(matches!(s.generate_menu(&p, vec![], 0, 3).await, Err(ServiceError::NoAcceptableRecipe(_))));
}

#[tokio::test]
async fn generator_quantities_are_normalized_to_requested_servings() {
    let s = fake(vec![draft("Four Person Dal", 4, &[("red lentils", 240.0, Unit::G), ("ghee", 4.0, Unit::Tsp)])], vec![], vec![]);
    let mut p = prefs(&["lentils"]);
    p.servings = 2;
    let m = s.generate_menu(&p, vec![], 0, 3).await.unwrap();
    let r = &m.recipes[0];
    assert_eq!(r.servings, 2);
    assert_eq!(r.ingredients[0].quantity, 120.0);
    assert_eq!(r.ingredients[1].quantity, 2.0);
}

#[tokio::test]
async fn shopping_flags_reflect_what_user_has() {
    let s = fake(vec![draft("Dal", 2, &[("red lentils", 120.0, Unit::G), ("salt", 0.5, Unit::Tsp), ("onion", 1.0, Unit::Piece)])], vec![], vec![]);
    let m = s.generate_menu(&prefs(&["masoor dal"]), vec![], 0, 3).await.unwrap();
    let ing = &m.recipes[0].ingredients;
    assert!(!ing[0].needs_shopping, "alias of user ingredient");
    assert!(ing[1].pantry_staple && !ing[1].needs_shopping);
    assert!(ing[2].needs_shopping);
}

#[tokio::test]
async fn swap_recalculates_nutrition_and_updates_steps() {
    let s = demo_service();
    let mut p = prefs(&["paneer", "spinach", "rice"]);
    p.cuisine = Cuisine::Indian;
    let m = s.generate_menu(&p, vec![], 0, 3).await.unwrap();
    let r = m.recipes.iter().find(|r| r.ingredients.iter().any(|i| i.name == "paneer")).expect("a paneer recipe").clone();
    let paneer = r.ingredients.iter().find(|i| i.name == "paneer").unwrap();
    let swapped = s.swap_ingredient(&p, &r, "Paneer", DraftIngredient { name: "tofu".into(), quantity: paneer.quantity, unit: paneer.unit }).unwrap();
    assert!(swapped.ingredients.iter().any(|i| i.name == "tofu"));
    assert!(!swapped.ingredients.iter().any(|i| i.name == "paneer"));
    assert!(swapped.nutrition.per_serving.calories < r.nutrition.per_serving.calories, "tofu has fewer kcal than paneer");
    assert!(swapped.steps.iter().all(|st| !st.to_lowercase().contains("paneer")));
    assert_eq!(swapped.id, r.id);
    assert!(swapped.match_reasons.iter().any(|m| m.contains("Swapped paneer for tofu")));
}

#[tokio::test]
async fn swap_into_allergen_is_rejected() {
    let s = demo_service();
    let mut p = prefs(&["paneer", "spinach", "rice"]);
    p.allergies = vec!["soy".into()];
    let m = s.generate_menu(&p, vec![], 0, 3).await.unwrap();
    let r = &m.recipes[0];
    let target = r.ingredients[0].name.clone();
    let err = s.swap_ingredient(&p, r, &target, DraftIngredient { name: "tofu".into(), quantity: 100.0, unit: Unit::G }).unwrap_err();
    assert!(matches!(err, ServiceError::Unsafe(_)));
    let unknown = s.swap_ingredient(&p, r, &target, DraftIngredient { name: "mystery paste".into(), quantity: 10.0, unit: Unit::G }).unwrap_err();
    assert!(matches!(unknown, ServiceError::Unsafe(m) if m.contains("confirm")));
}

#[tokio::test]
async fn substitutions_are_filtered_and_priced() {
    let subs = vec![
        DraftSubstitute { name: "tofu".into(), quantity: 200.0, unit: Unit::G, reason: "vegan".into() },
        DraftSubstitute { name: "chickpeas".into(), quantity: 250.0, unit: Unit::G, reason: "pantry".into() },
        DraftSubstitute { name: "cashews".into(), quantity: 100.0, unit: Unit::G, reason: "creamy".into() },
    ];
    let s = fake(vec![draft("Paneer Thing", 2, &[("paneer", 200.0, Unit::G), ("spinach", 100.0, Unit::G)])], vec![], subs);
    let mut p = prefs(&["paneer"]);
    p.allergies = vec!["tree nuts".into()];
    let m = s.generate_menu(&p, vec![], 0, 3).await.unwrap();
    let opts = s.suggest_substitutions(&p, &m.recipes[0], "paneer").await.unwrap();
    let opt_names: Vec<&str> = opts.iter().map(|o| o.name.as_str()).collect();
    assert_eq!(opt_names, vec!["tofu", "chickpeas"]);
    let tofu = &opts[0];
    // paneer 200 g = 530 kcal → tofu 200 g = 288 kcal; per serving delta ≈ -121.
    assert_eq!(tofu.calories_change_per_serving, Some(-121.0));
    assert!(tofu.per_serving_after.is_some());

    let missing = s.suggest_substitutions(&p, &m.recipes[0], "saffron").await.unwrap_err();
    assert!(matches!(missing, ServiceError::NotFound(_)));
}

#[tokio::test]
async fn demo_substitutions_come_from_dataset() {
    let s = demo_service();
    let mut p = prefs(&["paneer", "spinach", "rice", "tofu"]);
    p.cuisine = Cuisine::Indian;
    let m = s.generate_menu(&p, vec![], 0, 3).await.unwrap();
    let r = m.recipes.iter().find(|r| r.ingredients.iter().any(|i| i.name == "paneer")).unwrap();
    let opts = s.suggest_substitutions(&p, r, "paneer").await.unwrap();
    assert!(!opts.is_empty());
    assert_eq!(opts[0].name, "tofu", "user-owned substitute ranks first");
}

#[tokio::test]
async fn infeasible_targets_are_reported_on_menu() {
    let s = demo_service();
    let mut p = prefs(&["chickpeas", "spinach"]);
    p.targets.calories = 250.0;
    p.targets.protein_g = 70.0;
    let m = s.generate_menu(&p, vec![], 0, 3).await.unwrap();
    assert!(!m.warnings.is_empty());
    assert!(m.recipes.iter().all(|r| r.target_check.status == bitewise_backend::recipes::model::TargetStatus::Infeasible));
}

// ---------- HTTP API ----------

fn app_with(service: MenuService) -> axum::Router {
    router(AppState::new(Arc::new(service), Some("test".into())))
}

async fn call(app: &axum::Router, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let req = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(match body {
            Some(b) => Body::from(b.to_string()),
            None => Body::empty(),
        })
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

#[tokio::test]
async fn api_health_reports_mode() {
    let app = app_with(demo_service());
    let (st, body) = call(&app, "GET", "/api/health", None).await;
    assert_eq!(st, StatusCode::OK);
    // Minimal: no provider, model or dataset details.
    assert_eq!(body, json!({"status": "ok", "demo": true}));
}

#[tokio::test]
async fn api_menu_regenerate_substitute_swap_round_trip() {
    let app = app_with(demo_service());
    let prefs = json!({"ingredients": ["paneer", "spinach", "rice", "tomatoes", "yogurt"], "cuisine": "indian", "servings": 2});
    let (st, menu) = call(&app, "POST", "/api/menu", Some(json!({"preferences": prefs}))).await;
    assert_eq!(st, StatusCode::OK, "{menu}");
    let recipes = menu["recipes"].as_array().unwrap();
    assert_eq!(recipes.len(), 3);

    let target = recipes[1].clone();
    let keep: Vec<String> = recipes.iter().map(|r| r["name"].as_str().unwrap().to_string()).collect();
    let (st, newr) = call(
        &app,
        "POST",
        &format!("/api/recipes/{}/regenerate", target["id"].as_str().unwrap()),
        Some(json!({"preferences": prefs, "avoid_recipe_names": keep, "variation": 3})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{newr}");
    assert!(!keep.contains(&newr["name"].as_str().unwrap().to_string()));

    let first = recipes[0].clone();
    let ing = first["ingredients"][0]["name"].as_str().unwrap().to_string();
    let id = first["id"].as_str().unwrap();
    let (st, subs) =
        call(&app, "POST", &format!("/api/recipes/{id}/substitutions"), Some(json!({"preferences": prefs, "recipe": first, "ingredient": ing})))
            .await;
    assert_eq!(st, StatusCode::OK, "{subs}");
    let opt = subs["options"][0].clone();
    assert!(opt["name"].is_string());

    let (st, swapped) = call(
        &app,
        "POST",
        &format!("/api/recipes/{id}/swap"),
        Some(json!({"preferences": prefs, "recipe": first, "ingredient": ing, "replacement": {"name": opt["name"], "quantity": opt["quantity"], "unit": opt["unit"]}})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{swapped}");
    assert_eq!(swapped["id"], first["id"]);
    assert!(swapped["ingredients"].as_array().unwrap().iter().any(|i| i["name"] == opt["name"]));
}

#[tokio::test]
async fn api_rejects_bad_json_and_invalid_input() {
    let app = app_with(demo_service());
    let req = Request::builder().method("POST").uri("/api/menu").header("content-type", "application/json").body(Body::from("{nope")).unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);

    let (st, body) = call(&app, "POST", "/api/menu", Some(json!({"preferences": {"ingredients": [], "servings": 99}}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["error"]["code"], "invalid_input");
    let fields: Vec<&str> = body["error"]["fields"].as_array().unwrap().iter().map(|f| f["field"].as_str().unwrap()).collect();
    assert!(fields.contains(&"ingredients") && fields.contains(&"servings"));

    let (st, _) = call(&app, "POST", "/api/menu", Some(json!({"preferences": {"ingredients": ["rice"], "diet": "carnivore"}}))).await;
    assert!(st == StatusCode::UNPROCESSABLE_ENTITY || st == StatusCode::BAD_REQUEST, "unknown enum rejected");
}

#[tokio::test]
async fn api_rejects_id_mismatch() {
    let app = app_with(demo_service());
    let prefs = json!({"ingredients": ["chickpeas", "tomatoes"]});
    let (_, menu) = call(&app, "POST", "/api/menu", Some(json!({"preferences": prefs}))).await;
    let r = menu["recipes"][0].clone();
    let (st, body) = call(
        &app,
        "POST",
        "/api/recipes/wrong-id/swap",
        Some(json!({"preferences": prefs, "recipe": r, "ingredient": "x", "replacement": {"name": "rice", "quantity": 1, "unit": "g"}})),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "id_mismatch");
}

#[tokio::test]
async fn api_maps_provider_failures_without_leaking_details() {
    for (err, status, code) in [
        (GenerationError::RateLimited { retry_after_secs: Some(20) }, StatusCode::TOO_MANY_REQUESTS, "rate_limited"),
        (GenerationError::Timeout, StatusCode::GATEWAY_TIMEOUT, "provider_timeout"),
        (GenerationError::Authentication, StatusCode::BAD_GATEWAY, "provider_auth"),
        (GenerationError::Provider("secret upstream body".into()), StatusCode::BAD_GATEWAY, "provider_error"),
        (GenerationError::InvalidResponse("garbage".into()), StatusCode::BAD_GATEWAY, "invalid_model_response"),
    ] {
        let s =
            MenuService::new(Arc::new(FakeGenerator { menu: Mutex::new(Some(Err(err))), singles: Mutex::new(VecDeque::new()), subs: vec![] }), db());
        let app = app_with(s);
        let (st, body) = call(&app, "POST", "/api/menu", Some(json!({"preferences": {"ingredients": ["rice"]}}))).await;
        assert_eq!(st, status);
        assert_eq!(body["error"]["code"], code);
        assert!(!body.to_string().contains("secret upstream body"));
        if code == "rate_limited" {
            assert_eq!(body["error"]["retry_after_secs"], 20);
        }
    }
}

#[tokio::test]
async fn weekly_menu_generates_requested_count() {
    let s = demo_service();
    let p = prefs(&["tomatoes", "chickpeas", "rice"]);
    let m = s.generate_menu(&p, vec![], 0, 7).await.unwrap();
    assert_eq!(m.recipes.len(), 7, "returns 7 distinct recipes for the week");
    for r in &m.recipes {
        assert!(bitewise_backend::ai::schema::check_dish_name(&r.name).is_ok(), "{} is not a standard dish name", r.name);
    }
}
