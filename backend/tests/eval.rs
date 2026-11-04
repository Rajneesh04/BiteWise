//! Eval scoring, comparison and judge parsing.

use std::sync::Arc;

use async_trait::async_trait;
use bitewise_backend::ai::demo::DemoGenerator;
use bitewise_backend::ai::rig_generator::{CompletionBackend, LlmCall};
use bitewise_backend::ai::GenerationError;
use bitewise_backend::eval::{self, Metrics, RunRecord, Scenario, ScenarioFile};
use bitewise_backend::nutrition::{NutritionSource, StaticNutritionDb};
use bitewise_backend::recipes::model::{MealSlot, NutritionTargets, Preferences};
use bitewise_backend::recipes::{MenuService, WeekRequest};

fn db() -> Arc<dyn NutritionSource> {
    Arc::new(StaticNutritionDb::builtin())
}

fn scenario() -> Scenario {
    Scenario {
        id: "t".into(),
        description: "test".into(),
        preferences: Preferences { ingredients: vec!["paneer".into(), "spinach".into(), "rice".into()], max_cook_minutes: 40, ..Default::default() },
        daily_targets: NutritionTargets { calories: 2100.0, protein_g: 110.0, carbs_g: Some(250.0), fat_g: Some(75.0), ..Default::default() },
        meal_slots: vec![MealSlot::Lunch, MealSlot::Dinner],
        days: 7,
        request: None,
    }
}

#[test]
fn shipped_scenarios_parse() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/eval/scenarios.json")).unwrap();
    let file: ScenarioFile = serde_json::from_str(&text).unwrap();
    assert_eq!(file.scenarios.len(), 13);
    let mut ids: Vec<&str> = file.scenarios.iter().map(|s| s.id.as_str()).collect();
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 13, "ids are unique");
    assert!(file.scenarios.iter().all(|s| s.meal_slots.len() >= 2));
}

#[tokio::test]
async fn score_measures_variety_fit_and_pantry_from_the_plan() {
    let d = db();
    let sc = scenario();
    let s = MenuService::new(Arc::new(DemoGenerator::new(d.clone())), d.clone());
    let req = WeekRequest {
        preferences: sc.preferences.clone(),
        daily_targets: sc.daily_targets.clone(),
        meal_slots: sc.meal_slots.clone(),
        days: 7,
        variation: 1,
        avoid_recipe_names: vec![],
        request: None,
    };
    let plan = s.generate_week(&req).await.unwrap();
    let m = eval::score(&plan, &sc, d.as_ref(), 1.234, None);
    assert_eq!(m.meals, 14);
    assert_eq!(m.latency_s, 1.2);
    assert!(m.max_protein_per_day >= 1 && m.max_protein_per_week >= m.max_protein_per_day);
    assert!(m.distinct_proteins >= 2);
    assert!(m.day_kcal_err_mean_pct >= 0.0 && m.day_kcal_err_mean_pct <= m.day_kcal_err_max_pct);
    assert!((0.0..=100.0).contains(&m.pantry_use_pct));
    assert_eq!(m.nonstandard_names, 0);
    assert_eq!(m.unverified_line_pct, 0.0, "demo recipes are fully in the dataset");
    let cells = eval::cells(&plan, d.as_ref());
    assert_eq!(cells.len(), 14);
    // Some dishes (e.g. a vegetable curry) legitimately have no protein centre.
    assert!(cells.iter().filter(|c| c.main_protein.is_some()).count() >= 10);
}

fn rec(id: &str, variety: usize, kcal_err: f64) -> RunRecord {
    RunRecord {
        scenario: id.into(),
        repeat: 0,
        prompt_version: "v".into(),
        model: "m".into(),
        variety_check: true,
        error: None,
        stats: None,
        metrics: Some(Metrics { variety_violations: variety, day_kcal_err_mean_pct: kcal_err, ..Default::default() }),
        cells: vec![],
    }
}

#[test]
fn compare_uses_only_shared_scenarios_and_marks_direction() {
    let a = vec![rec("x", 4, 10.0), rec("y", 2, 20.0), rec("only-a", 100, 90.0)];
    let b = vec![rec("x", 0, 12.0), rec("y", 0, 18.0)];
    let out = eval::compare("A", &a, "B", &b);
    assert!(out.contains("Compared on 2 shared scenario(s): x, y."), "{out}");
    assert!(out.contains("| variety_violations | 3 | 0 | -3.0 (better) |"), "{out}");
    assert!(out.contains("| day_kcal_err_mean_pct | 15 | 15 | same |"), "{out}");
    let card = eval::scorecard(&a);
    assert!(card.contains("| **mean** |"));
}

#[test]
fn missing_ingredients_are_ranked_by_frequency() {
    let mut a = rec("x", 0, 0.0);
    a.metrics.as_mut().unwrap().unverified_ingredients = vec!["poha".into(), "curry leaves".into()];
    let mut b = rec("y", 0, 0.0);
    b.metrics.as_mut().unwrap().unverified_ingredients = vec!["poha".into()];
    assert_eq!(eval::missing_ingredients(&[a, b]), vec![("poha".to_string(), 2), ("curry leaves".to_string(), 1)]);
}

struct Judge(&'static str);

#[async_trait]
impl CompletionBackend for Judge {
    fn vendor(&self) -> &str {
        "fake"
    }
    fn model(&self) -> &str {
        "judge"
    }
    async fn complete(&self, call: LlmCall) -> Result<String, GenerationError> {
        assert!(call.prompt.contains("RUBRIC"));
        assert!(call.prompt.contains("Monday Lunch: Palak Paneer (main protein: paneer)"));
        Ok(self.0.to_string())
    }
}

#[tokio::test]
async fn judge_scores_are_parsed_and_clamped() {
    let cells = vec![eval::CellRecord {
        day: "Monday".into(),
        slot: MealSlot::Lunch,
        name: "Palak Paneer".into(),
        main_protein: Some("paneer".into()),
        kcal: 700.0,
        protein_g: 35.0,
        repeat: false,
    }];
    let j = Judge(r#"{"real_dishes": 9, "coherence": 4, "variety": 0, "practicality": 3, "issues": ["Monday lunch: fine"]}"#);
    let s = eval::judge(&j, &scenario(), &cells).await.unwrap();
    assert_eq!((s.real_dishes, s.coherence, s.variety, s.practicality), (5, 4, 1, 3));
    assert_eq!(s.issues.len(), 1);
}
