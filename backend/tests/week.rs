//! Weekly planner: meal cadence, proportional target split, plan assembly,
//! single-meal swap, prompt alignment and HTTP contract.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use bitewise_backend::ai::demo::{template_names_for, DemoGenerator};
use bitewise_backend::ai::prompt_set::PromptSet;
use bitewise_backend::ai::prompts::menu_prompt;
use bitewise_backend::ai::rig_generator::{CompletionBackend, LlmCall, LlmRecipeGenerator};
use bitewise_backend::ai::{GenerationContext, GenerationError, MealPlanContext};
use bitewise_backend::api::{router, AppState};
use bitewise_backend::nutrition::{Macros, NutritionSource, StaticNutritionDb};
use bitewise_backend::recipes::model::{Cuisine, DietPreference, MealSlot, NutritionTargets, Preferences, TargetPriority, WeekPlan};
use bitewise_backend::recipes::plan::{remaining_targets, slot_shares, slot_targets};
use bitewise_backend::recipes::variety::{
    cells_to_replace, check, describe, dominant_protein, forbidden_for, protein_key, Labeled, VarietyRules, Violation,
};
use bitewise_backend::recipes::{MenuService, ServiceError, WeekRequest, WeekSwapRequest};
use bitewise_backend::validation::validate_cadence;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

use MealSlot::{Breakfast, Dinner, Lunch, Snack};

fn db() -> Arc<dyn NutritionSource> {
    Arc::new(StaticNutritionDb::builtin())
}

fn demo_service() -> MenuService {
    let db = db();
    MenuService::new(Arc::new(DemoGenerator::new(db.clone())), db)
}

fn daily() -> NutritionTargets {
    NutritionTargets { calories: 2100.0, protein_g: 110.0, carbs_g: Some(250.0), fat_g: Some(75.0), priority: TargetPriority::Balance }
}

fn base_prefs() -> Preferences {
    Preferences {
        ingredients: ["paneer", "spinach", "rice", "tomatoes", "onion", "chickpeas", "oats", "banana", "greek yogurt"]
            .iter()
            .map(|s| s.to_string())
            .collect(),
        max_cook_minutes: 40,
        ..Default::default()
    }
}

fn week_req(slots: &[MealSlot]) -> WeekRequest {
    WeekRequest {
        preferences: base_prefs(),
        daily_targets: daily(),
        meal_slots: slots.to_vec(),
        days: 7,
        variation: 1,
        avoid_recipe_names: vec![],
        request: None,
    }
}

// ---------- cadence math ----------

#[test]
fn shares_are_proportional_over_selected_slots_only() {
    let shares = slot_shares(&[Dinner, Lunch, Snack, Lunch]);
    let slots: Vec<MealSlot> = shares.iter().map(|(s, _)| *s).collect();
    assert_eq!(slots, vec![Lunch, Snack, Dinner], "deduplicated and in time-of-day order");
    let total: f64 = shares.iter().map(|(_, v)| v).sum();
    assert!((total - 1.0).abs() < 1e-9);
    // Weights 35 / 15 / 30 normalized over 80.
    assert!((shares[0].1 - 35.0 / 80.0).abs() < 1e-9);
    assert!((shares[1].1 - 15.0 / 80.0).abs() < 1e-9);
    assert!((shares[2].1 - 30.0 / 80.0).abs() < 1e-9);

    let two = slot_shares(&[Lunch, Dinner]);
    assert!((two[0].1 - 35.0 / 65.0).abs() < 1e-9);
}

#[test]
fn slot_targets_add_back_up_to_the_daily_targets() {
    for slots in [vec![Lunch, Dinner], vec![Lunch, Snack, Dinner], MealSlot::ALL.to_vec(), vec![Breakfast, Snack]] {
        let parts: Vec<NutritionTargets> = slot_shares(&slots).iter().map(|(_, s)| slot_targets(&daily(), *s)).collect();
        let kcal: f64 = parts.iter().map(|t| t.calories).sum();
        let protein: f64 = parts.iter().map(|t| t.protein_g).sum();
        let carbs: f64 = parts.iter().map(|t| t.carbs_g.unwrap()).sum();
        let fat: f64 = parts.iter().map(|t| t.fat_g.unwrap()).sum();
        assert!((kcal - 2100.0).abs() <= 2.0, "{slots:?}: {kcal}");
        assert!((protein - 110.0).abs() <= 0.3, "{slots:?}: {protein}");
        assert!((carbs - 250.0).abs() <= 0.3);
        assert!((fat - 75.0).abs() <= 0.3);
    }
}

#[test]
fn swap_target_absorbs_the_rest_of_the_day_within_a_band() {
    let nominal = slot_targets(&daily(), 0.4);
    // Other meals ate 1100 kcal / 70 g protein, so 1000 kcal remain, inside
    // the 588–1092 kcal band around the 840 kcal nominal.
    let others = [Macros { calories: 1100.0, protein_g: 70.0, carbs_g: 150.0, fat_g: 40.0 }];
    let t = remaining_targets(&daily(), &nominal, &others);
    assert_eq!(t.calories, 1000.0);
    assert!((t.protein_g - 40.0).abs() < 0.11, "110 - 70 = 40 g is inside the band: {}", t.protein_g);
    // Nothing eaten elsewhere: capped at 1.3× nominal, not the full day.
    let t = remaining_targets(&daily(), &nominal, &[]);
    assert_eq!(t.calories, (840.0f64 * 1.3).round());
    // Others overshot: floored at 0.7× nominal.
    let big = [Macros { calories: 2500.0, protein_g: 150.0, carbs_g: 300.0, fat_g: 100.0 }];
    let t = remaining_targets(&daily(), &nominal, &big);
    assert_eq!(t.calories, (840.0f64 * 0.7).round());
}

#[test]
fn cadence_requires_two_meals_and_sane_daily_targets() {
    let errs = validate_cadence(&[Lunch], &daily(), 7).unwrap_err();
    assert!(errs.iter().any(|e| e.field == "meal_slots"), "{errs:?}");
    let errs = validate_cadence(&[Lunch, Lunch], &daily(), 7).unwrap_err();
    assert!(errs.iter().any(|e| e.field == "meal_slots"), "duplicates do not count twice");
    let bad = NutritionTargets { calories: 600.0, protein_g: 400.0, ..daily() };
    let fields: Vec<String> = validate_cadence(&[Lunch, Dinner], &bad, 9).unwrap_err().into_iter().map(|e| e.field).collect();
    for f in ["daily_targets.calories", "daily_targets.protein_g", "days"] {
        assert!(fields.contains(&f.to_string()), "missing {f}: {fields:?}");
    }
    assert_eq!(validate_cadence(&[Dinner, Lunch], &daily(), 7).unwrap(), vec![Lunch, Dinner]);
}

// ---------- plan assembly (demo generator) ----------

fn all_names(plan: &WeekPlan) -> Vec<String> {
    plan.days.iter().flat_map(|d| d.meals.iter().map(|m| m.recipe.name.clone())).collect()
}

#[tokio::test]
async fn week_plan_renders_only_selected_slots_for_seven_days() {
    let s = demo_service();
    let plan = s.generate_week(&week_req(&[Dinner, Lunch, Snack])).await.unwrap();
    assert_eq!(plan.days.len(), 7);
    assert_eq!(plan.meal_slots, vec![Lunch, Snack, Dinner]);
    assert_eq!(plan.days[0].name, "Monday");
    assert_eq!(plan.days[6].name, "Sunday");
    for day in &plan.days {
        let slots: Vec<MealSlot> = day.meals.iter().map(|m| m.slot).collect();
        assert_eq!(slots, vec![Lunch, Snack, Dinner], "{}", day.name);
        for m in &day.meals {
            let expected = plan.slot_shares.iter().find(|s| s.slot == m.slot).unwrap();
            assert_eq!(m.targets, expected.targets);
            if m.slot == Snack {
                assert!(template_names_for(Snack).contains(&m.recipe.name.as_str()), "{} is not a snack", m.recipe.name);
            }
        }
    }
    // Recipe ids are unique so the client can address any single meal.
    let mut ids: Vec<&str> = plan.days.iter().flat_map(|d| d.meals.iter().map(|m| m.recipe.id.as_str())).collect();
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 21);
    // Within a slot, a name only recurs on days flagged as repeats.
    for slot in [Lunch, Snack, Dinner] {
        let fresh: Vec<&str> =
            plan.days.iter().flat_map(|d| d.meals.iter().filter(|m| m.slot == slot && !m.repeat).map(|m| m.recipe.name.as_str())).collect();
        let mut dedup = fresh.clone();
        dedup.sort();
        dedup.dedup();
        assert_eq!(dedup.len(), fresh.len(), "{slot:?} repeats without the repeat flag");
    }
    // Lunch and dinner draw from the same templates but never share a dish.
    let lunch: Vec<String> = plan.days.iter().map(|d| d.meals[0].recipe.name.clone()).collect();
    assert!(plan.days.iter().all(|d| !lunch.contains(&d.meals[2].recipe.name)));
}

#[tokio::test]
async fn week_meals_are_sized_toward_their_share() {
    let s = demo_service();
    let plan = s.generate_week(&week_req(&[Breakfast, Lunch, Dinner])).await.unwrap();
    for day in &plan.days {
        let kcal: f64 = day.meals.iter().map(|m| m.recipe.nutrition.per_serving.calories).sum();
        assert!((kcal - 2100.0).abs() / 2100.0 < 0.35, "{}: {kcal:.0} kcal is far from 2100", day.name);
        for m in &day.meals {
            assert!(m.recipe.nutrition.per_serving.calories > 0.0);
            assert!(m.recipe.ingredients.iter().any(|i| i.category.is_some()), "grocery categories annotated");
        }
    }
    let breakfasts: Vec<&str> = plan.days.iter().map(|d| d.meals[0].recipe.name.as_str()).collect();
    assert!(breakfasts.iter().all(|b| template_names_for(Breakfast).contains(b)));
}

#[tokio::test]
async fn vegetarian_weeks_exclude_eggs_and_eggetarian_allows_them() {
    let s = demo_service();
    let mut req = week_req(&[Breakfast, Snack, Dinner]);
    req.preferences.ingredients.push("eggs".into());
    req.preferences.diet = DietPreference::Vegetarian;
    let plan = s.generate_week(&req).await.unwrap();
    let egg_lines: Vec<String> = plan
        .days
        .iter()
        .flat_map(|d| d.meals.iter().flat_map(|m| m.recipe.ingredients.iter().map(|i| i.name.clone())))
        .filter(|n| n.contains("egg") && !n.contains("eggplant") || n.contains("mayo"))
        .collect();
    assert!(egg_lines.is_empty(), "vegetarian plan used {egg_lines:?}");

    req.preferences.diet = DietPreference::Eggetarian;
    let plan = s.generate_week(&req).await.unwrap();
    let has_egg = plan.days.iter().any(|d| d.meals.iter().any(|m| m.recipe.ingredients.iter().any(|i| i.name == "eggs")));
    assert!(has_egg, "eggetarian plan with eggs on hand should use them somewhere");
}

#[tokio::test]
async fn too_few_distinct_recipes_repeat_with_a_warning() {
    let s = demo_service();
    let mut req = week_req(&[Breakfast, Lunch]);
    req.preferences.diet = DietPreference::Vegan;
    req.preferences.max_cook_minutes = 10;
    let plan = s.generate_week(&req).await.unwrap();
    assert!(plan.days.iter().any(|d| d.meals.iter().any(|m| m.repeat)));
    assert!(plan.warnings.iter().any(|w| w.contains("repeat")), "{:?}", plan.warnings);
}

#[tokio::test]
async fn whole_new_week_avoids_previous_dishes_where_possible() {
    let s = demo_service();
    let first = s.generate_week(&week_req(&[Breakfast, Snack])).await.unwrap();
    let mut req = week_req(&[Breakfast, Snack]);
    req.avoid_recipe_names = all_names(&first);
    req.days = 3;
    let second = s.generate_week(&req).await.unwrap();
    assert_eq!(second.days.len(), 3);
    let old = all_names(&first);
    assert!(all_names(&second).iter().any(|n| !old.contains(n)));
}

#[tokio::test]
async fn swapping_one_meal_targets_what_the_day_still_needs() {
    let s = demo_service();
    let plan = s.generate_week(&week_req(&[Lunch, Snack, Dinner])).await.unwrap();
    let wed = &plan.days[2];
    let others: Vec<Macros> = wed.meals.iter().filter(|m| m.slot != Lunch).map(|m| m.recipe.nutrition.per_serving).collect();
    let req = WeekSwapRequest {
        preferences: base_prefs(),
        daily_targets: daily(),
        meal_slots: plan.meal_slots.clone(),
        slot: Lunch,
        other_meals: others.clone(),
        avoid_recipe_names: all_names(&plan),
        variation: 9,
        other_recipes: wed.meals.iter().filter(|m| m.slot != Lunch).map(|m| m.recipe.clone()).collect(),
        request: None,
    };
    let meal = s.swap_week_meal(&req).await.unwrap();
    assert_eq!(meal.slot, Lunch);
    assert!(!all_names(&plan).contains(&meal.recipe.name), "{} already in the plan", meal.recipe.name);
    let nominal = plan.slot_shares.iter().find(|x| x.slot == Lunch).unwrap().targets.clone();
    assert_eq!(meal.targets, remaining_targets(&daily(), &nominal, &others));

    let mut bad = req.clone();
    bad.slot = Breakfast;
    assert!(matches!(s.swap_week_meal(&bad).await, Err(ServiceError::Invalid(_))));
    let mut bad = req;
    bad.other_meals = vec![Macros { calories: f64::NAN, ..Macros::default() }];
    assert!(matches!(s.swap_week_meal(&bad).await, Err(ServiceError::Invalid(_))));
}

// ---------- prompt alignment (live path) ----------

fn plan_ctx(slot: MealSlot, slots: &[MealSlot]) -> GenerationContext {
    let shares = slot_shares(slots);
    let share = shares.iter().find(|(s, _)| *s == slot).unwrap().1;
    let mut prefs = base_prefs();
    prefs.targets = slot_targets(&daily(), share);
    prefs.cuisines = vec![Cuisine::Indian, Cuisine::Continental];
    GenerationContext {
        prefs,
        vocabulary: vec!["paneer".into()],
        avoid_recipe_names: vec![],
        variation: 0,
        retry_feedback: None,
        meal_plan: Some(MealPlanContext {
            slot,
            selected_slots: slots.to_vec(),
            daily_targets: Some(daily()),
            share: Some(share),
            all_shares: shares,
            days: 7,
            request: None,
        }),
        avoid_main_proteins: vec![],
        dish_options: vec![],
        dish_notes: vec![],
        user_request: None,
    }
}

#[test]
fn prompt_passes_selected_slots_and_proportional_split() {
    let prompt = menu_prompt(&plan_ctx(Snack, &[Lunch, Snack, Dinner]), 7);
    assert!(prompt.contains("\"selected_meal_slots\": [\n    \"Lunch\",\n    \"Snack\",\n    \"Dinner\"\n  ]"), "{prompt}");
    assert!(prompt.contains("\"this_meal_slot\": \"Snack\""));
    assert!(prompt.contains("divided proportionally across ONLY the selected meal slots"));
    assert!(prompt.contains("\"slot_shares\""));
    assert!(prompt.contains("\"daily_targets_per_person\""));
    assert!(prompt.contains("one for each day of the week"));
    assert!(prompt.contains("Lunch, Dinner"), "names the other meals of the day");
    assert!(prompt.contains("\"Indian\"") && prompt.contains("\"Continental\""));
    assert!(!prompt.contains("Breakfast"), "skipped slots are not mentioned");
}

/// Proteins the scripted model rotates through (all in the nutrition dataset).
const PROTEINS: [&str; 7] = ["paneer", "tofu", "chickpeas", "edamame", "tempeh", "eggs", "salmon"];

/// How the scripted planner behaves.
#[derive(Clone, Copy, PartialEq)]
enum PlannerMode {
    /// Proteins rotate so no rule is broken.
    Varied,
    /// Every lunch and dinner is paneer on the first call, varied after feedback.
    PaneerFirst,
    /// Invalid output.
    Broken,
}

/// Scripted model: answers planner, named-recipe, batch and single-recipe
/// prompts, and records every prompt it sees.
struct Recording {
    prompts: Mutex<Vec<String>>,
    planner: PlannerMode,
    /// Dish whose recipe includes peanuts (to exercise rejection and retry).
    peanut_dish: Option<String>,
    /// Write every lunch around paneer whatever the planner said.
    paneer_lunches: bool,
    singles: Mutex<u32>,
}

impl Recording {
    fn with(planner: PlannerMode, peanut_dish: Option<&str>, paneer_lunches: bool) -> Arc<Self> {
        Arc::new(Self { prompts: Mutex::new(vec![]), planner, peanut_dish: peanut_dish.map(String::from), paneer_lunches, singles: Mutex::new(0) })
    }
    fn new() -> Arc<Self> {
        Self::with(PlannerMode::Varied, None, false)
    }
}

fn slot_in(prompt: &str) -> &'static str {
    for s in ["Breakfast", "Lunch", "Snack", "Dinner"] {
        if prompt.contains(&format!("\"this_meal_slot\": \"{s}\"")) {
            return s;
        }
    }
    "Meal"
}

/// A dish named "<Slot> <Protein> <n>" built around that protein.
fn rec(name: &str, peanuts: bool) -> Value {
    let protein = name.split_whitespace().nth(1).unwrap_or("tofu").to_lowercase();
    let protein = if PROTEINS.contains(&protein.as_str()) { protein } else { "tofu".into() };
    let mut ingredients = vec![
        json!({"name": protein, "quantity": 160, "unit": "g"}),
        json!({"name": "basmati rice", "quantity": 120, "unit": "g"}),
        json!({"name": "onion", "quantity": 1, "unit": "piece"}),
    ];
    if peanuts {
        ingredients.push(json!({"name": "peanuts", "quantity": 30, "unit": "g"}));
    }
    json!({
        "name": name, "description": "Simple.", "cuisine": "Indian",
        "servings": 2, "prep_minutes": 5, "cook_minutes": 15,
        "ingredients": ingredients,
        "steps": ["Prep.", "Cook.", "Serve."], "why_it_fits": ["Fits."], "substitutions": [],
        "estimated_calories_per_serving": 450
    })
}

struct Handle(Arc<Recording>);

#[async_trait]
impl CompletionBackend for Handle {
    fn vendor(&self) -> &str {
        "fake"
    }
    fn model(&self) -> &str {
        "fake-1"
    }
    async fn complete(&self, call: LlmCall) -> Result<String, GenerationError> {
        let r = &self.0;
        let p = call.prompt.clone();
        let planner_calls = {
            let mut prompts = r.prompts.lock().unwrap();
            prompts.push(p.clone());
            prompts.iter().filter(|x| x.contains("Plan the menu only")).count()
        };
        if p.contains("Plan the menu only") {
            if r.planner == PlannerMode::Broken {
                return Ok("no json here".into());
            }
            let paneer = r.planner == PlannerMode::PaneerFirst && planner_calls == 1;
            let slots: Vec<Value> = ["Breakfast", "Lunch", "Snack", "Dinner"]
                .iter()
                .enumerate()
                .filter(|(_, s)| p.contains(&format!("\"slot\": \"{s}\"")))
                .map(|(k, s)| {
                    let dishes: Vec<Value> = (0..7)
                        .map(|d| {
                            let protein = if paneer && (*s == "Lunch" || *s == "Dinner") { "paneer" } else { PROTEINS[(k + d) % 7] };
                            json!({"name": format!("{s} {} {}", cap(protein), d + 1), "main_protein": protein})
                        })
                        .collect();
                    json!({"slot": s, "dishes": dishes})
                })
                .collect();
            return Ok(json!({ "slots": slots }).to_string());
        }
        if let Some(rest) = p.split("DISHES_TO_WRITE:\n").nth(1) {
            let names: Vec<String> =
                rest.lines().take_while(|l| !l.trim().is_empty()).filter_map(|l| l.split_once(". ").map(|(_, n)| n.to_string())).collect();
            let recipes: Vec<Value> = names
                .iter()
                .map(|n| {
                    let peanuts = r.peanut_dish.as_deref() == Some(n.as_str());
                    if r.paneer_lunches && n.starts_with("Lunch") {
                        // Mislabelled by the planner: the recipe is really paneer.
                        let mut v = rec(n, peanuts);
                        v["ingredients"][0]["name"] = json!("paneer");
                        v
                    } else {
                        rec(n, peanuts)
                    }
                })
                .collect();
            return Ok(json!({ "recipes": recipes }).to_string());
        }
        if p.contains("Create ONE new") {
            // Pick a protein the prompt does not forbid.
            let forbidden =
                p.split("main proteins (they are already used enough this week): ").nth(1).and_then(|t| t.split(". ").next()).unwrap_or("");
            let protein = PROTEINS.iter().rev().find(|x| !forbidden.split(", ").any(|f| f == **x)).unwrap_or(&"tofu");
            let mut n = r.singles.lock().unwrap();
            *n += 1;
            return Ok(json!({ "recipes": [rec(&format!("Replacement {} {n}", cap(protein)), false)] }).to_string());
        }
        let slot = slot_in(&p);
        let recipes: Vec<Value> = (1..=7).map(|i| rec(&format!("{slot} {} {i}", cap(PROTEINS[i % 7])), false)).collect();
        Ok(json!({ "recipes": recipes }).to_string())
    }
}

fn cap(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
}

fn live(rec: &Arc<Recording>) -> MenuService {
    let generator = LlmRecipeGenerator::new(Handle(rec.clone()), Duration::from_secs(5), 1);
    MenuService::new(Arc::new(generator), db())
}

fn protein_days(plan: &WeekPlan, protein: &str) -> Vec<usize> {
    let d = db();
    plan.days
        .iter()
        .flat_map(|day| day.meals.iter().filter(|m| dominant_protein(&m.recipe, d.as_ref()).as_deref() == Some(protein)).map(|_| day.index))
        .collect()
}

#[tokio::test]
async fn live_week_plans_names_once_then_writes_small_chunks() {
    let rec = Recording::new();
    let (plan, stats) = live(&rec).generate_week_with_stats(&week_req(&[Lunch, Snack, Dinner])).await.unwrap();
    let prompts = rec.prompts.lock().unwrap().clone();
    let planners: Vec<&String> = prompts.iter().filter(|p| p.contains("Plan the menu only")).collect();
    let writers: Vec<&String> = prompts.iter().filter(|p| p.contains("DISHES_TO_WRITE:")).collect();
    assert_eq!(planners.len(), 1, "one planning call for the whole week");
    assert!(planners[0].contains("\"selected_meal_slots\""));
    assert!(planners[0].contains("at most once per day and at most 4 times"), "v3 planner states the weekly cap for 21 meals");
    // 3 slots × ceil(7 / 3) chunks; nothing else needed.
    assert_eq!(writers.len(), 9);
    assert_eq!(prompts.len(), 10);
    for w in &writers {
        assert!(w.contains("\"selected_meal_slots\""), "every writer call carries the cadence");
    }
    assert_eq!(plan.days.len(), 7);
    assert_eq!(plan.days[3].meals[1].recipe.name, "Snack Eggs 4", "names come from the planner, in day order");
    assert!(plan.days.iter().all(|d| d.meals.iter().all(|m| !m.repeat)));
    assert_eq!(stats.path, "planned");
    assert_eq!((stats.planner_attempts, stats.variety_cells_before), (1, 0));
    assert_eq!(plan.source.prompt_version.as_deref(), Some("v3"));
}

#[tokio::test]
async fn planner_breaking_variety_is_asked_again_with_specific_feedback() {
    let rec = Recording::with(PlannerMode::PaneerFirst, None, false);
    let (plan, stats) = live(&rec).generate_week_with_stats(&week_req(&[Lunch, Snack, Dinner])).await.unwrap();
    let prompts = rec.prompts.lock().unwrap().clone();
    let planners: Vec<&String> = prompts.iter().filter(|p| p.contains("Plan the menu only")).collect();
    assert_eq!(planners.len(), 2);
    assert!(planners[1].contains("Variety rules broken"), "{}", planners[1]);
    assert!(planners[1].contains("paneer is the main protein of 2 meals on Monday (Mon lunch, Mon dinner)"));
    // 14 lunches and dinners plus Saturday's snack in the rotation.
    assert!(planners[1].contains("paneer is the main protein 15 times this week"));
    assert_eq!(stats.planner_attempts, 2);
    assert_eq!(stats.plan_variety_cells, 0);
    let paneer = protein_days(&plan, "paneer");
    assert!(paneer.len() <= 4, "paneer on {paneer:?}");
}

#[tokio::test]
async fn mislabelled_dishes_are_caught_from_ingredients_and_replaced() {
    let rec = Recording::with(PlannerMode::Varied, None, true);
    let (plan, stats) = live(&rec).generate_week_with_stats(&week_req(&[Lunch, Snack, Dinner])).await.unwrap();
    assert!(stats.variety_cells_before > 0, "{stats:?}");
    assert_eq!(stats.variety_cells_after, 0, "{stats:?}");
    let paneer = protein_days(&plan, "paneer");
    let mut unique = paneer.clone();
    unique.dedup();
    assert_eq!(unique.len(), paneer.len(), "paneer twice on one day: {paneer:?}");
    assert!(paneer.len() <= 4, "paneer on {paneer:?}");
    let replacement_prompts: Vec<String> = rec.prompts.lock().unwrap().iter().filter(|p| p.contains("Create ONE new")).cloned().collect();
    assert!(replacement_prompts.iter().all(|p| p.contains("do not build this dish around these main proteins")));
}

#[tokio::test]
async fn variety_check_can_be_switched_off_for_baselines() {
    let rec = Recording::with(PlannerMode::PaneerFirst, None, false);
    let generator = LlmRecipeGenerator::new(Handle(rec.clone()), Duration::from_secs(5), 1);
    let s = MenuService::new(Arc::new(generator), db()).with_variety(false);
    let (_, stats) = s.generate_week_with_stats(&week_req(&[Lunch, Dinner])).await.unwrap();
    assert_eq!(stats.planner_attempts, 1);
    assert_eq!(stats.variety_cells_before, 0, "no post-write check when off");
}

#[tokio::test]
async fn rejected_planned_dish_is_replaced_without_touching_the_rest() {
    let rec = Recording::with(PlannerMode::Varied, Some("Dinner Paneer 5"), false);
    let mut req = week_req(&[Lunch, Dinner]);
    req.preferences.allergies = vec!["peanuts".into()];
    let (plan, stats) = live(&rec).generate_week_with_stats(&req).await.unwrap();
    // Day index 4: dinner was "Dinner Paneer 5" (k = 2 for dinner in the 4-slot list).
    let friday_dinner = &plan.days[4].meals[1].recipe;
    assert!(friday_dinner.name.starts_with("Replacement"), "{}", friday_dinner.name);
    assert!(friday_dinner.ingredients.iter().all(|i| i.name != "peanuts"));
    assert_eq!(plan.days[3].meals[1].recipe.name, "Dinner Salmon 4");
    assert_eq!((stats.dishes_rejected, stats.dishes_replaced), (1, 1));
}

#[tokio::test]
async fn invalid_plan_falls_back_to_slot_batches() {
    let rec = Recording::with(PlannerMode::Broken, None, false);
    let (plan, stats) = live(&rec).generate_week_with_stats(&week_req(&[Lunch, Snack, Dinner])).await.unwrap();
    assert_eq!(plan.days.len(), 7);
    assert!(plan.days[0].meals[0].recipe.name.starts_with("Lunch") || plan.days[0].meals[0].recipe.name.starts_with("Replacement"));
    assert_eq!(stats.path, "batches_after_plan_error");
}

// ---------- variety rules ----------

#[test]
fn protein_labels_normalize_to_one_key_per_source() {
    let d = db();
    let k = |s: &str| protein_key(s, d.as_ref());
    assert_eq!(k("Paneer").as_deref(), Some("paneer"));
    assert_eq!(k("cottage cheese").as_deref(), Some("paneer"));
    assert_eq!(k("chana").as_deref(), Some("chickpeas"));
    assert_eq!(k("rajma").as_deref(), Some("kidney beans"));
    assert_eq!(k("masoor dal").as_deref(), Some("lentils"));
    assert_eq!(k("dal").as_deref(), Some("lentils"));
    assert_eq!(k("chicken thigh").as_deref(), Some("chicken"));
    assert_eq!(k("curd").as_deref(), Some("yogurt"));
    assert_eq!(k("none"), None);
    assert_eq!(k("Mixed Vegetables"), None);
}

#[test]
fn weekly_cap_scales_with_meals() {
    assert_eq!(VarietyRules::for_plan(2, 7).max_per_week, 3);
    assert_eq!(VarietyRules::for_plan(3, 7).max_per_week, 4);
    assert_eq!(VarietyRules::for_plan(4, 7).max_per_week, 5);
    assert_eq!(VarietyRules::for_plan(2, 2).max_per_week, 2);
}

fn lab(slot: usize, day: usize, p: &str) -> Labeled {
    Labeled { slot, day, protein: (p != "-").then(|| p.to_string()) }
}

#[test]
fn smallest_fix_drops_later_same_day_repeats_then_latest_over_cap() {
    let rules = VarietyRules { max_per_day: 1, max_per_week: 2 };
    // paneer: Mon lunch + Mon dinner (same day), Wed lunch, Fri dinner => 4 uses, cap 2.
    let cells = vec![lab(0, 0, "paneer"), lab(1, 0, "paneer"), lab(0, 1, "tofu"), lab(1, 1, "-"), lab(0, 2, "paneer"), lab(1, 4, "paneer")];
    let v = check(&cells, rules);
    assert!(v.iter().any(|x| matches!(x, Violation::SameDay { day: 0, .. })));
    assert!(v.iter().any(|x| matches!(x, Violation::OverWeek { count: 4, .. })));
    // Drop Mon dinner (same day), then Fri dinner (latest beyond the cap).
    assert_eq!(cells_to_replace(&cells, rules), vec![(1, 0), (1, 4)]);
    assert_eq!(forbidden_for(&cells, 1, 1, rules), vec!["paneer".to_string(), "tofu".to_string()]);
    assert!(describe(&v, &[Lunch, Dinner], rules).contains("paneer is the main protein of 2 meals on Monday (Mon lunch, Mon dinner)"));
}

#[test]
fn dominant_protein_comes_from_ingredient_weights() {
    let s = demo_service();
    let d = db();
    let menu = futures::executor::block_on(s.generate_menu_for_slot(&base_prefs(), Some(Lunch), vec![], 0, 3, None)).unwrap();
    for r in &menu.recipes {
        let p = dominant_protein(r, d.as_ref());
        assert!(p.is_some(), "{} has no protein centre", r.name);
    }
}

#[tokio::test]
async fn demo_weeks_follow_the_variety_rules() {
    let s = demo_service();
    let mut req = week_req(&[Breakfast, Lunch, Snack, Dinner]);
    req.preferences.ingredients = vec!["paneer".into(), "spinach".into(), "rice".into(), "tomatoes".into(), "onion".into()];
    let (plan, stats) = s.generate_week_with_stats(&req).await.unwrap();
    let d = db();
    let rules = VarietyRules::for_plan(4, 7);
    let labels: Vec<Labeled> = plan
        .days
        .iter()
        .flat_map(|day| day.meals.iter().enumerate().map(move |(j, m)| (day.index, j, m)))
        .filter(|(_, _, m)| !m.repeat)
        .map(|(day, j, m)| Labeled { slot: j, day, protein: dominant_protein(&m.recipe, d.as_ref()) })
        .collect();
    let same_day: Vec<Violation> = check(&labels, rules).into_iter().filter(|v| matches!(v, Violation::SameDay { .. })).collect();
    assert!(same_day.is_empty(), "{same_day:?}\n{stats:?}");
    assert!(protein_days(&plan, "paneer").len() <= rules.max_per_week + 2, "{stats:?}");
}

#[tokio::test]
async fn swapped_dish_avoids_the_days_other_proteins() {
    let s = demo_service();
    let plan = s.generate_week(&week_req(&[Lunch, Dinner])).await.unwrap();
    let d = db();
    for day in [0usize, 2, 4] {
        let other = plan.days[day].meals[1].recipe.clone();
        let other_protein = dominant_protein(&other, d.as_ref());
        let meal = s
            .swap_week_meal(&WeekSwapRequest {
                preferences: base_prefs(),
                daily_targets: daily(),
                meal_slots: vec![Lunch, Dinner],
                slot: Lunch,
                other_meals: vec![other.nutrition.per_serving],
                avoid_recipe_names: all_names(&plan),
                variation: day as u64,
                other_recipes: vec![other],
                request: None,
            })
            .await
            .unwrap();
        assert_ne!(dominant_protein(&meal.recipe, d.as_ref()), other_protein, "day {day}: {}", meal.recipe.name);
    }
}

// ---------- prompt versions ----------

#[test]
fn prompt_versions_load_from_builtin_and_directory() {
    let v2 = PromptSet::builtin("v2").unwrap();
    let v3 = PromptSet::load("v3", None).unwrap();
    assert!(v2.planner.contains("reuse fresh ingredients"), "v2 is the unchanged baseline");
    assert!(v3.planner.contains("{{max_per_week}}"));
    assert!(v3.system.contains("Variety:"));
    assert!(PromptSet::load("v9", None).is_err());

    let dir = std::env::temp_dir().join(format!("bw-prompts-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("v9")).unwrap();
    std::fs::write(dir.join("v9/planner.md"), "Plan {{days}} days, cap {{max_per_week}}, seed {{variation}}.").unwrap();
    std::fs::write(dir.join("v9/system.md"), "Custom system.").unwrap();
    let v9 = PromptSet::load("v9", Some(&dir)).unwrap();
    assert_eq!(v9.render_planner(7, 42, 4), "Plan 7 days, cap 4, seed 42.");
    assert_eq!(v9.system, "Custom system.");
    // A directory override of a built-in version falls back per file.
    std::fs::create_dir_all(dir.join("v3")).unwrap();
    std::fs::write(dir.join("v3/system.md"), "Edited v3 system.").unwrap();
    let v3_edit = PromptSet::load("v3", Some(&dir)).unwrap();
    assert_eq!(v3_edit.system, "Edited v3 system.");
    assert_eq!(v3_edit.planner, v3.planner);
    std::fs::write(dir.join("v9/planner.md"), "Plan {{dayz}}").unwrap();
    assert!(PromptSet::load("v9", Some(&dir)).is_err(), "typos in placeholders are caught");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn invented_titles_are_rejected_and_standard_names_pass() {
    use bitewise_backend::ai::schema::check_dish_name;
    for ok in ["Paneer Bhurji", "Dal Tadka", "Rajma Chawal", "Spinach and Mushroom Omelette", "Chicken and Broccoli Stir-Fry"] {
        assert!(check_dish_name(ok).is_ok(), "{ok}");
    }
    for bad in ["Ember-Kissed Paneer Tikka Rice Bowl With Smoky Peppers", "Paneer Night: A Celebration", "Wow! Dal"] {
        assert!(check_dish_name(bad).is_err(), "{bad}");
    }
    for name in bitewise_backend::ai::demo::template_names() {
        assert!(check_dish_name(name).is_ok(), "demo template {name}");
    }
}

// ---------- HTTP ----------

/// Calls as one guest (the proxy's `mg_guest` cookie), so saved plans are owned.
async fn call(app: &axum::Router, path: &str, body: Value) -> (StatusCode, Value) {
    let req = Request::builder()
        .method("POST")
        .uri(path)
        .header("content-type", "application/json")
        .header("x-bitewise-guest", "6f1c7e3a-2b4d-4c8e-9a1f-0d2e3f4a5b6c")
        .body(Body::from(body.to_string()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

#[tokio::test]
async fn api_week_and_meal_swap_round_trip() {
    let app = router(AppState::new(Arc::new(demo_service()), None));
    let prefs =
        json!({"ingredients": ["paneer", "spinach", "rice", "oats", "banana"], "servings": 2, "max_cook_minutes": 40, "diet": "high_protein_veg"});
    let daily = json!({"calories": 2200, "protein_g": 140, "carbs_g": 240, "fat_g": 70});
    let (st, plan) = call(&app, "/api/week", json!({"preferences": prefs, "daily_targets": daily, "meal_slots": ["Lunch", "snack", "Dinner"]})).await;
    assert_eq!(st, StatusCode::OK, "{plan}");
    assert_eq!(plan["days"].as_array().unwrap().len(), 7);
    assert_eq!(plan["meal_slots"], json!(["lunch", "snack", "dinner"]));
    assert_eq!(plan["days"][0]["meals"][1]["slot"], "snack");
    let share_sum: f64 = plan["slot_shares"].as_array().unwrap().iter().map(|s| s["share"].as_f64().unwrap()).sum();
    assert!((share_sum - 1.0).abs() < 0.005);

    // The server swaps from the stored plan; old clients' extra fields are ignored.
    let (st, meal) = call(
        &app,
        "/api/week/meals/swap",
        json!({"plan_id": plan["id"], "day": 1, "preferences": prefs, "daily_targets": daily, "meal_slots": ["lunch", "snack", "dinner"], "slot": "snack", "other_meals": []}),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{meal}");
    assert_eq!(meal["slot"], "snack");
    assert!(meal["recipe"]["ingredients"].as_array().unwrap().len() >= 2);

    let (st, err) = call(&app, "/api/week", json!({"preferences": prefs, "daily_targets": daily, "meal_slots": ["dinner"]})).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(err["error"]["code"], "invalid_input");
    assert_eq!(err["error"]["fields"][0]["field"], "meal_slots");
}
