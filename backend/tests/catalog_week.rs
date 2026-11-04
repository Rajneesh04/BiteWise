//! Weeks, swaps and dish ideas planned from the dish catalog (mock model).

use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use bitewise_backend::ai::demo::DemoGenerator;
use bitewise_backend::ai::rig_generator::{CompletionBackend, LlmCall, LlmRecipeGenerator};
use bitewise_backend::ai::GenerationError;
use bitewise_backend::nutrition::{NutritionSource, StaticNutritionDb};
use bitewise_backend::recipes::catalog::Catalog;
use bitewise_backend::recipes::model::{DietPreference, MealSlot, NutritionTargets, Preferences, TargetPriority, WeekPlan};
use bitewise_backend::recipes::variety::VarietyRules;
use bitewise_backend::recipes::{MenuService, WeekRequest, WeekSwapRequest};
use serde_json::{json, Value};

use MealSlot::{Breakfast, Dinner, Lunch};

#[derive(Clone, Copy, PartialEq)]
enum Planner {
    /// Piles on one protein (distinct dishes) and adds one invented dish per slot.
    Lazy,
    /// Returns unusable output.
    Broken,
}

struct Mock {
    planner: Planner,
    prompts: Mutex<Vec<String>>,
}

#[derive(Clone)]
struct Handle(Arc<Mock>);

fn recipe(name: &str) -> Value {
    json!({
        "name": name, "description": "Home style.", "cuisine": "Indian",
        "servings": 2, "prep_minutes": 5, "cook_minutes": 15,
        "ingredients": [
            {"name": "basmati rice", "quantity": 120, "unit": "g"},
            {"name": "onion", "quantity": 1, "unit": "piece"},
            {"name": "spinach", "quantity": 100, "unit": "g"}
        ],
        "steps": ["Prep.", "Cook.", "Serve."], "why_it_fits": ["Fits."], "substitutions": [],
        "estimated_calories_per_serving": 450
    })
}

/// Options as (name, main protein) per slot.
fn options_with_protein(prompt: &str) -> Vec<(String, Vec<(String, String)>)> {
    let block = prompt.split("DISH_OPTIONS (").nth(1).unwrap_or("");
    let mut out: Vec<(String, Vec<(String, String)>)> = Vec::new();
    for line in block.lines().skip(1) {
        if line.trim().is_empty() {
            if out.is_empty() {
                continue;
            }
            break;
        }
        if let Some(rest) = line.strip_prefix("- ") {
            let name = rest.split(" (").next().unwrap_or(rest).to_string();
            let protein = rest.split("main protein ").nth(1).and_then(|t| t.split(';').next()).unwrap_or("none").to_string();
            if let Some(last) = out.last_mut() {
                last.1.push((name, protein));
            }
        } else if let Some(slot) = line.strip_suffix(':') {
            out.push((slot.to_string(), Vec::new()));
        }
    }
    out
}

/// Option names per slot from the planner prompt's DISH_OPTIONS block.
fn options(prompt: &str) -> Vec<(String, Vec<String>)> {
    let block = prompt.split("DISH_OPTIONS (").nth(1).unwrap_or("");
    let mut out: Vec<(String, Vec<String>)> = Vec::new();
    for line in block.lines().skip(1) {
        if line.trim().is_empty() {
            if out.is_empty() {
                continue;
            }
            break;
        }
        if let Some(rest) = line.strip_prefix("- ") {
            let name = rest.split(" (").next().unwrap_or(rest).to_string();
            if let Some(last) = out.last_mut() {
                last.1.push(name);
            }
        } else if let Some(slot) = line.strip_suffix(':') {
            out.push((slot.to_string(), Vec::new()));
        }
    }
    out
}

#[async_trait]
impl CompletionBackend for Handle {
    fn vendor(&self) -> &str {
        "fake"
    }
    fn model(&self) -> &str {
        "fake-1"
    }
    async fn complete(&self, call: LlmCall) -> Result<String, GenerationError> {
        let p = call.prompt.clone();
        self.0.prompts.lock().unwrap().push(p.clone());
        if p.contains("Plan the menu only") {
            if self.0.planner == Planner::Broken {
                return Ok("not json".into());
            }
            let mut used: Vec<String> = Vec::new();
            let slots: Vec<Value> = options_with_protein(&p)
                .into_iter()
                .map(|(slot, opts)| {
                    // Same-protein dishes first, so the plan breaks the variety rules.
                    let mut sorted: Vec<(String, String)> = opts.into_iter().filter(|(n, _)| !used.contains(n)).collect();
                    sorted.sort_by_key(|(_, pr)| if pr == "none" { 1 } else { 0 });
                    let top = sorted[0].1.clone();
                    sorted.sort_by_key(|(_, pr)| if *pr == top { 0 } else { 1 });
                    used.extend(sorted.iter().take(6).map(|(n, _)| n.clone()));
                    let mut dishes: Vec<Value> = sorted.iter().take(6).map(|(n, pr)| json!({"name": n, "main_protein": pr})).collect();
                    dishes.push(json!({"name": format!("Mystery Curry {slot}"), "main_protein": "none"}));
                    json!({"slot": slot, "dishes": dishes})
                })
                .collect();
            return Ok(json!({ "slots": slots }).to_string());
        }
        if let Some(rest) = p.split("DISHES_TO_WRITE:\n").nth(1) {
            let recipes: Vec<Value> = rest
                .lines()
                .take_while(|l| !l.trim().is_empty())
                .filter_map(|l| l.split_once(". ").map(|(_, n)| n.split(" — ").next().unwrap_or(n).to_string()))
                .map(|n| recipe(&n))
                .collect();
            return Ok(json!({ "recipes": recipes }).to_string());
        }
        // Free generation (fallback path).
        let n = self.0.prompts.lock().unwrap().len();
        Ok(json!({ "recipes": (0..7).map(|i| recipe(&format!("Free Dish {n} {i}"))).collect::<Vec<_>>() }).to_string())
    }
}

fn db() -> Arc<dyn NutritionSource> {
    Arc::new(StaticNutritionDb::builtin())
}

fn service(planner: Planner) -> (MenuService, Arc<Mock>) {
    let mock = Arc::new(Mock { planner, prompts: Mutex::new(Vec::new()) });
    let generator = LlmRecipeGenerator::new(Handle(mock.clone()), Duration::from_secs(5), 1);
    (MenuService::new(Arc::new(generator), db()).with_catalog(Arc::new(Catalog::builtin())), mock)
}

fn prefs(diet: DietPreference) -> Preferences {
    Preferences { ingredients: vec!["paneer".into(), "spinach".into(), "rice".into()], diet, max_cook_minutes: 40, ..Default::default() }
}

fn req(diet: DietPreference, slots: &[MealSlot]) -> WeekRequest {
    WeekRequest {
        preferences: prefs(diet),
        daily_targets: NutritionTargets {
            calories: 2100.0,
            protein_g: 110.0,
            carbs_g: Some(250.0),
            fat_g: Some(75.0),
            priority: TargetPriority::Balance,
        },
        meal_slots: slots.to_vec(),
        days: 7,
        variation: 3,
        avoid_recipe_names: vec![],
        request: None,
    }
}

fn names(plan: &WeekPlan) -> Vec<String> {
    plan.days.iter().flat_map(|d| d.meals.iter().map(|m| m.recipe.name.clone())).collect()
}

/// Every dish is from the catalog, distinct, fits the diet, and main proteins follow the rules.
fn assert_catalog_week(plan: &WeekPlan, cat: &Catalog, diet: DietPreference, slots: usize) {
    let all = names(plan);
    assert_eq!(all.len(), 7 * slots);
    let mut unique = all.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(unique.len(), all.len(), "repeated dishes: {all:?}");
    let rules = VarietyRules::for_plan(slots, 7);
    let mut week: std::collections::HashMap<String, usize> = Default::default();
    for day in &plan.days {
        let mut today: Vec<String> = Vec::new();
        for m in &day.meals {
            let dish = cat.find(&m.recipe.name).unwrap_or_else(|| panic!("{} is not a catalog dish", m.recipe.name));
            assert!(dish.diet.fits(diet), "{} doesn't fit {diet:?}", dish.name);
            assert!(dish.slots.contains(&m.slot), "{} is not a {:?} dish", dish.name, m.slot);
            if let Some(p) = &dish.main_protein {
                assert!(!today.contains(p), "{p} twice on {}", day.name);
                today.push(p.clone());
                *week.entry(p.clone()).or_default() += 1;
            }
        }
    }
    for (p, n) in week {
        assert!(n <= rules.max_per_week, "{p} {n} times");
    }
}

#[tokio::test]
async fn week_is_planned_from_catalog_and_repaired() {
    let (svc, mock) = service(Planner::Lazy);
    let cat = Catalog::builtin();
    let (plan, stats) = svc.generate_week_with_stats(&req(DietPreference::Vegetarian, &[Lunch, Dinner])).await.unwrap();
    assert_catalog_week(&plan, &cat, DietPreference::Vegetarian, 2);
    assert!(stats.catalog);
    assert_eq!(stats.path, "catalog");
    assert_eq!(stats.off_catalog, 2, "one invented dish per slot");
    assert!(stats.plan_variety_cells >= 4, "same-protein picks were replaced: {}", stats.plan_variety_cells);

    let prompts = mock.prompts.lock().unwrap();
    let planner = prompts.iter().find(|p| p.contains("Plan the menu only")).unwrap();
    assert!(planner.contains("DISH_OPTIONS"));
    assert!(planner.contains("Choose every dish ONLY from the DISH_OPTIONS"));
    for (_, opts) in options(planner) {
        assert!(!opts.is_empty() && opts.len() <= 30);
        for o in opts {
            let d = cat.find(&o).unwrap();
            assert!(d.diet.fits(DietPreference::Vegetarian), "{o} offered to a vegetarian");
        }
    }
    let writer = prompts.iter().find(|p| p.contains("DISHES_TO_WRITE")).unwrap();
    assert!(writer.contains("key ingredients"), "catalog notes are passed to the recipe writer");
}

#[tokio::test]
async fn planner_failure_still_gives_a_catalog_week() {
    let (svc, _) = service(Planner::Broken);
    let cat = Catalog::builtin();
    let (plan, stats) = svc.generate_week_with_stats(&req(DietPreference::NoPreference, &[Breakfast, Lunch, Dinner])).await.unwrap();
    assert_catalog_week(&plan, &cat, DietPreference::NoPreference, 3);
    assert_eq!(stats.path, "catalog_auto");
}

#[tokio::test]
async fn vegan_and_eggetarian_weeks_respect_diet() {
    let cat = Catalog::builtin();
    for diet in [DietPreference::Vegan, DietPreference::Eggetarian, DietPreference::HighProteinVeg] {
        let (svc, _) = service(Planner::Lazy);
        let (plan, _) = svc.generate_week_with_stats(&req(diet, &[Breakfast, Lunch, Dinner])).await.unwrap();
        assert_catalog_week(&plan, &cat, diet, 3);
    }
}

#[tokio::test]
async fn new_week_avoids_previous_dishes() {
    let (svc, _) = service(Planner::Lazy);
    let first = svc.generate_week(&req(DietPreference::Vegetarian, &[Lunch, Dinner])).await.unwrap();
    let mut r = req(DietPreference::Vegetarian, &[Lunch, Dinner]);
    r.avoid_recipe_names = names(&first);
    r.variation = 4;
    let second = svc.generate_week(&r).await.unwrap();
    let before = names(&first);
    assert!(names(&second).iter().all(|n| !before.contains(n)));
}

#[tokio::test]
async fn swap_picks_a_catalog_dish_with_a_different_protein() {
    let (svc, _) = service(Planner::Lazy);
    let cat = Catalog::builtin();
    let r = req(DietPreference::Vegetarian, &[Lunch, Dinner]);
    let plan = svc.generate_week(&r).await.unwrap();
    let day = &plan.days[2];
    let other = day.meals.iter().find(|m| m.slot == Lunch).unwrap();
    let current = day.meals.iter().find(|m| m.slot == Dinner).unwrap();
    let meal = svc
        .swap_week_meal(&WeekSwapRequest {
            preferences: r.preferences.clone(),
            daily_targets: r.daily_targets.clone(),
            meal_slots: vec![Lunch, Dinner],
            slot: Dinner,
            other_meals: vec![other.recipe.nutrition.per_serving],
            avoid_recipe_names: names(&plan),
            variation: 11,
            other_recipes: vec![other.recipe.clone()],
            request: None,
        })
        .await
        .unwrap();
    let dish = cat.find(&meal.recipe.name).expect("catalog dish");
    assert_ne!(dish.name, current.recipe.name);
    assert!(!names(&plan).contains(&dish.name));
    let other_protein = cat.find(&other.recipe.name).and_then(|d| d.main_protein.clone());
    if other_protein.is_some() {
        assert_ne!(dish.main_protein, other_protein);
    }
}

#[tokio::test]
async fn dish_ideas_come_from_the_catalog() {
    let (svc, _) = service(Planner::Lazy);
    let cat = Catalog::builtin();
    let menu = svc.generate_menu_for_slot(&prefs(DietPreference::Vegan), Some(Breakfast), vec![], 5, 3, None).await.unwrap();
    assert_eq!(menu.recipes.len(), 3);
    let mut proteins = Vec::new();
    for r in &menu.recipes {
        let d = cat.find(&r.name).expect("catalog dish");
        assert!(d.slots.contains(&Breakfast));
        assert!(d.diet.fits(DietPreference::Vegan));
        if let Some(p) = &d.main_protein {
            assert!(!proteins.contains(p), "{p} repeated");
            proteins.push(p.clone());
        }
    }
    let one = svc
        .regenerate_recipe_for_slot(&prefs(DietPreference::Vegan), Some(Breakfast), menu.recipes.iter().map(|r| r.name.clone()).collect(), 6, None)
        .await
        .unwrap();
    assert!(cat.find(&one.name).is_some());
    assert!(!menu.recipes.iter().any(|r| r.name == one.name));
}

#[tokio::test]
async fn too_small_a_catalog_falls_back_to_free_generation() {
    let tiny = Catalog::from_jsonl(
        r#"{"name":"Kanda Poha","aliases":[],"slots":["breakfast"],"cuisine":"indian","region":"maharashtrian","diet":"vegan","main_protein":"none","kind":"meal","serve_with":"","minutes":20,"advance_prep":null,"key_ingredients":["flattened rice","onion","peanuts"]}"#,
    )
    .unwrap();
    let mock = Arc::new(Mock { planner: Planner::Lazy, prompts: Mutex::new(Vec::new()) });
    let generator = LlmRecipeGenerator::new(Handle(mock.clone()), Duration::from_secs(5), 1);
    let svc = MenuService::new(Arc::new(generator), db()).with_catalog(Arc::new(tiny));
    let (_, stats) = svc.generate_week_with_stats(&req(DietPreference::Vegan, &[Breakfast, Lunch])).await.unwrap();
    assert!(!stats.catalog);
    assert!(!mock.prompts.lock().unwrap().iter().any(|p| p.contains("DISH_OPTIONS")));
}

#[tokio::test]
async fn demo_generator_ignores_the_catalog() {
    let db = db();
    let svc = MenuService::new(Arc::new(DemoGenerator::new(db.clone())), db).with_catalog(Arc::new(Catalog::builtin()));
    let (_, stats) = svc.generate_week_with_stats(&req(DietPreference::Vegetarian, &[Lunch, Dinner])).await.unwrap();
    assert!(!stats.catalog);
    assert_eq!(stats.path, "batches");
}
