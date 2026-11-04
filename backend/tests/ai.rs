use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use bitewise_backend::ai::config::{build_generator, AiSettings, ModeSetting};
use bitewise_backend::ai::rig_generator::{map_provider_error, CompletionBackend, LlmCall, LlmRecipeGenerator};
use bitewise_backend::ai::schema::{extract_json, parse_response, response_schema, LlmMenu, LlmSubstitutes};
use bitewise_backend::ai::{GenerationContext, GenerationError, RecipeGenerator};
use bitewise_backend::nutrition::{StaticNutritionDb, Unit};
use bitewise_backend::recipes::model::{GenerationMode, Preferences};
use rig_core::{ProviderError, ProviderResponseError};

pub const VALID_RECIPE: &str = r#"{
  "name": "Goblin Dal",
  "description": "Comforting lentils.",
  "cuisine": "Indian",
  "servings": 2,
  "prep_minutes": 5,
  "cook_minutes": "15",
  "ingredients": [
    {"name": "Red Lentils", "quantity": 120, "unit": "g"},
    {"name": "ghee", "quantity": "1/2", "unit": "tablespoon"},
    {"name": "onion", "quantity": 1, "unit": "piece"}
  ],
  "steps": ["Rinse.", "Boil.", "Temper.", "Serve.", "Garnish.", "Eat."],
  "why_it_fits": ["Uses your lentils"],
  "substitutions": [{"ingredient": "ghee", "alternative": "vegetable oil", "note": "vegan"}],
  "estimated_calories_per_serving": 300
}"#;

fn menu_json(recipes: &[&str]) -> String {
    format!(r#"{{"recipes":[{}]}}"#, recipes.join(","))
}

fn ctx() -> GenerationContext {
    GenerationContext {
        prefs: Preferences { ingredients: vec!["lentils".into()], ..Default::default() },
        vocabulary: vec!["red lentils (dry)".into()],
        avoid_recipe_names: vec![],
        variation: 0,
        retry_feedback: None,
        meal_plan: None,
        avoid_main_proteins: vec![],
        dish_options: vec![],
        dish_notes: vec![],
        user_request: None,
    }
}

// ---------- schema parsing ----------

#[test]
fn parses_fenced_json_with_lenient_numbers_and_units() {
    let text = format!("Sure! Here you go:\n```json\n{}\n```", menu_json(&[VALID_RECIPE]));
    let menu: LlmMenu = parse_response(&text).unwrap();
    let d = menu.recipes.into_iter().next().unwrap().into_draft().unwrap();
    assert_eq!(d.cook_minutes, 15);
    assert_eq!(d.ingredients[0].name, "red lentils");
    assert_eq!(d.ingredients[1].quantity, 0.5);
    assert_eq!(d.ingredients[1].unit, Unit::Tbsp);
    assert_eq!(d.steps.len(), 5, "extra steps are merged into the fifth");
    assert_eq!(d.steps[4], "Garnish. Eat.");
    assert_eq!(d.model_calories_per_serving, Some(300.0));
}

#[test]
fn rejects_responses_that_do_not_match_schema() {
    assert!(matches!(parse_response::<LlmMenu>("no json here"), Err(GenerationError::InvalidResponse(_))));
    assert!(matches!(parse_response::<LlmMenu>(r#"{"recipes":[{"name":"x"}]}"#), Err(GenerationError::InvalidResponse(_))));
    let bad_unit = VALID_RECIPE.replace("\"unit\": \"g\"", "\"unit\": \"handful\"");
    assert!(parse_response::<LlmMenu>(&menu_json(&[&bad_unit])).is_err());
}

#[test]
fn content_rules_are_enforced_on_normalization() {
    let two_steps = VALID_RECIPE.replace(r#"["Rinse.", "Boil.", "Temper.", "Serve.", "Garnish.", "Eat."]"#, r#"["Rinse.", "Boil."]"#);
    let m: LlmMenu = parse_response(&menu_json(&[&two_steps])).unwrap();
    assert!(m.recipes.into_iter().next().unwrap().into_draft().unwrap_err().contains("3 steps"));

    let negative = VALID_RECIPE.replace("\"quantity\": 120", "\"quantity\": -5");
    let m: LlmMenu = parse_response(&menu_json(&[&negative])).unwrap();
    assert!(m.recipes.into_iter().next().unwrap().into_draft().is_err());

    let servings = VALID_RECIPE.replace("\"servings\": 2", "\"servings\": 40");
    let m: LlmMenu = parse_response(&menu_json(&[&servings])).unwrap();
    assert!(m.recipes.into_iter().next().unwrap().into_draft().is_err());
}

#[test]
fn response_schema_is_provider_friendly() {
    let schema = serde_json::to_string(&response_schema::<LlmMenu>()).unwrap();
    assert!(!schema.contains("\"format\""));
    assert!(!schema.contains("$schema"));
    assert!(schema.contains("\"piece\""), "unit enum is exposed");
    let subs = serde_json::to_string(&response_schema::<LlmSubstitutes>()).unwrap();
    assert!(subs.contains("options"));
}

#[test]
fn extract_json_finds_object() {
    assert_eq!(extract_json("x {\"a\":1} y"), Some("{\"a\":1}"));
    assert_eq!(extract_json("nothing"), None);
}

// ---------- provider error mapping ----------

#[test]
fn maps_provider_errors_to_application_errors() {
    let mut headers = http::HeaderMap::new();
    headers.insert("retry-after", "3".parse().unwrap());
    let rate =
        ProviderError::ProviderResponse(ProviderResponseError::new(http::StatusCode::TOO_MANY_REQUESTS, "slow down").with_headers(Some(headers)));
    assert_eq!(map_provider_error(&rate), GenerationError::RateLimited { retry_after_secs: Some(3) });

    let auth = ProviderError::ProviderResponse(ProviderResponseError::new(http::StatusCode::UNAUTHORIZED, "bad key"));
    assert_eq!(map_provider_error(&auth), GenerationError::Authentication);

    let server = ProviderError::ProviderResponse(ProviderResponseError::new(http::StatusCode::INTERNAL_SERVER_ERROR, "boom"));
    assert!(matches!(map_provider_error(&server), GenerationError::Provider(m) if !m.contains("boom")));

    let gateway = ProviderError::ProviderResponse(ProviderResponseError::new(http::StatusCode::GATEWAY_TIMEOUT, ""));
    assert_eq!(map_provider_error(&gateway), GenerationError::Timeout);

    assert!(matches!(map_provider_error(&ProviderError::Truncated), GenerationError::InvalidResponse(_)));
    assert!(matches!(map_provider_error(&ProviderError::Response("garbled".into())), GenerationError::InvalidResponse(_)));
}

// ---------- generator retry behaviour with a scripted backend ----------

struct Scripted {
    replies: Mutex<VecDeque<Result<String, GenerationError>>>,
    prompts: Mutex<Vec<String>>,
    calls: AtomicUsize,
    delay: Option<Duration>,
}

impl Scripted {
    fn new(replies: Vec<Result<String, GenerationError>>) -> Self {
        Self { replies: Mutex::new(replies.into()), prompts: Mutex::new(vec![]), calls: AtomicUsize::new(0), delay: None }
    }
}

#[derive(Clone)]
struct Handle(Arc<Scripted>);

impl std::ops::Deref for Handle {
    type Target = Scripted;
    fn deref(&self) -> &Scripted {
        &self.0
    }
}

#[async_trait]
impl CompletionBackend for Handle {
    fn vendor(&self) -> &str {
        "scripted"
    }
    fn model(&self) -> &str {
        "test-model"
    }
    async fn complete(&self, call: LlmCall) -> Result<String, GenerationError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.prompts.lock().unwrap().push(call.prompt);
        if let Some(d) = self.delay {
            tokio::time::sleep(d).await;
        }
        self.replies.lock().unwrap().pop_front().unwrap_or(Err(GenerationError::Provider("script exhausted".into())))
    }
}

#[tokio::test]
async fn retries_invalid_output_with_feedback_then_succeeds() {
    let backend = Handle(Arc::new(Scripted::new(vec![Ok("I can't do JSON today".into()), Ok(menu_json(&[VALID_RECIPE]))])));
    let generator = LlmRecipeGenerator::new(backend.clone(), Duration::from_secs(5), 2);
    let drafts = generator.generate_menu(&ctx(), 3).await.unwrap();
    assert_eq!(drafts.len(), 1);
    assert_eq!(backend.calls.load(Ordering::SeqCst), 2);
    let prompts = backend.prompts.lock().unwrap();
    assert!(prompts[1].contains("previous answer was rejected"));
    assert_eq!(generator.source().mode, GenerationMode::Live);
}

#[tokio::test]
async fn gives_up_after_max_attempts_on_invalid_output() {
    let backend = Handle(Arc::new(Scripted::new(vec![Ok("{}".into()), Ok("{}".into()), Ok("{}".into())])));
    let generator = LlmRecipeGenerator::new(backend.clone(), Duration::from_secs(5), 2);
    assert!(matches!(generator.generate_menu(&ctx(), 3).await, Err(GenerationError::InvalidResponse(_))));
    assert_eq!(backend.calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn does_not_retry_authentication_errors() {
    let backend = Handle(Arc::new(Scripted::new(vec![Err(GenerationError::Authentication), Ok(menu_json(&[VALID_RECIPE]))])));
    let generator = LlmRecipeGenerator::new(backend.clone(), Duration::from_secs(5), 3);
    assert_eq!(generator.regenerate_recipe(&ctx()).await.unwrap_err(), GenerationError::Authentication);
    assert_eq!(backend.calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn retries_transient_provider_errors_once() {
    let backend = Handle(Arc::new(Scripted::new(vec![Err(GenerationError::Provider("503".into())), Ok(menu_json(&[VALID_RECIPE]))])));
    let generator = LlmRecipeGenerator::new(backend.clone(), Duration::from_secs(5), 2);
    assert_eq!(generator.regenerate_recipe(&ctx()).await.unwrap().name, "Goblin Dal");
}

#[tokio::test]
async fn short_rate_limit_is_retried_long_one_is_surfaced() {
    let backend =
        Handle(Arc::new(Scripted::new(vec![Err(GenerationError::RateLimited { retry_after_secs: Some(0) }), Ok(menu_json(&[VALID_RECIPE]))])));
    let generator = LlmRecipeGenerator::new(backend.clone(), Duration::from_secs(5), 2);
    assert!(generator.regenerate_recipe(&ctx()).await.is_ok());

    let backend = Handle(Arc::new(Scripted::new(vec![Err(GenerationError::RateLimited { retry_after_secs: Some(60) })])));
    let generator = LlmRecipeGenerator::new(backend, Duration::from_secs(5), 2);
    assert_eq!(generator.regenerate_recipe(&ctx()).await.unwrap_err(), GenerationError::RateLimited { retry_after_secs: Some(60) });
}

#[tokio::test]
async fn slow_provider_times_out() {
    let mut s = Scripted::new(vec![Ok(menu_json(&[VALID_RECIPE]))]);
    s.delay = Some(Duration::from_millis(500));
    let generator = LlmRecipeGenerator::new(Handle(Arc::new(s)), Duration::from_millis(50), 2);
    assert_eq!(generator.generate_menu(&ctx(), 3).await.unwrap_err(), GenerationError::Timeout);
}

// ---------- configuration ----------

#[test]
fn demo_mode_and_invalid_model_reference() {
    let db = Arc::new(StaticNutritionDb::builtin());
    let demo = AiSettings {
        mode: ModeSetting::Demo,
        model_ref: "openai:gpt-5.4-mini".into(),
        timeout: Duration::from_secs(1),
        max_attempts: 1,
        prompt_version: "v3".into(),
        prompts_dir: None,
        max_inflight: 0,
    };
    let built = build_generator(&demo, db.clone()).unwrap();
    assert_eq!(built.generator.source().mode, GenerationMode::Demo);
    assert!(built.demo_reason.is_some());

    let bad = AiSettings { mode: ModeSetting::Auto, model_ref: "no-model-here".into(), ..demo.clone() };
    assert!(build_generator(&bad, db.clone()).is_err());

    let unknown = AiSettings { mode: ModeSetting::Auto, model_ref: "notavendor:model".into(), ..demo };
    assert!(build_generator(&unknown, db).is_err());
}
