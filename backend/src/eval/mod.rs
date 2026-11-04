//! Offline evaluation of week generation: fixed scenarios, a scorecard of
//! measurable quality metrics, and comparison between runs. The `eval` binary
//! drives this; everything here is pure so it can be tested.

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::ai::rig_generator::{CompletionBackend, LlmCall};
use crate::ai::schema::{check_dish_name, parse_response, response_schema};
use crate::ai::usage::UsageSnapshot;
use crate::ai::GenerationError;
use crate::nutrition::NutritionSource;
use crate::recipes::model::{MealSlot, NutritionTargets, Preferences, TargetStatus, WeekPlan};
use crate::recipes::service::WeekStats;
use crate::recipes::variety::{self, Labeled, VarietyRules};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScenarioFile {
    pub scenarios: Vec<Scenario>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Scenario {
    pub id: String,
    pub description: String,
    pub preferences: Preferences,
    pub daily_targets: NutritionTargets,
    pub meal_slots: Vec<MealSlot>,
    #[serde(default = "seven")]
    pub days: usize,
    /// Optional free-text request, as typed in the app.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request: Option<String>,
}

fn seven() -> usize {
    7
}

/// One generated cell, kept in results for human review.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CellRecord {
    pub day: String,
    pub slot: MealSlot,
    pub name: String,
    pub main_protein: Option<String>,
    pub kcal: f64,
    pub protein_g: f64,
    pub repeat: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Metrics {
    pub latency_s: f64,
    pub calls: Option<u64>,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub invalid_responses: Option<u64>,
    pub meals: usize,
    pub repeats: usize,
    /// Highest count of one main protein on a single day.
    pub max_protein_per_day: usize,
    /// Highest count of one main protein across the week.
    pub max_protein_per_week: usize,
    pub top_protein: Option<String>,
    pub distinct_proteins: usize,
    /// Cells that would have to change for the variety rules to hold.
    pub variety_violations: usize,
    pub day_kcal_err_mean_pct: f64,
    pub day_kcal_err_max_pct: f64,
    pub day_protein_err_mean_pct: f64,
    pub meals_on_or_near_target_pct: f64,
    /// Share of non-staple ingredient lines the person already has.
    pub pantry_use_pct: f64,
    pub to_buy_items: usize,
    /// Share of ingredient lines with no nutrition record.
    pub unverified_line_pct: f64,
    pub unverified_ingredients: Vec<String>,
    /// Dish names failing the standard-name check (should be 0).
    pub nonstandard_names: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub judge: Option<JudgeScores>,
}

/// One scenario run, one line in `results.jsonl`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunRecord {
    pub scenario: String,
    pub repeat: usize,
    pub prompt_version: String,
    pub model: String,
    pub variety_check: bool,
    pub error: Option<String>,
    pub stats: Option<WeekStats>,
    pub metrics: Option<Metrics>,
    pub cells: Vec<CellRecord>,
}

fn pct(part: f64, whole: f64) -> f64 {
    if whole <= 0.0 {
        0.0
    } else {
        (part / whole * 1000.0).round() / 10.0
    }
}

/// Cells of the plan with their main protein (from ingredient weights).
pub fn cells(plan: &WeekPlan, db: &dyn NutritionSource) -> Vec<CellRecord> {
    plan.days
        .iter()
        .flat_map(|d| {
            d.meals.iter().map(move |m| CellRecord {
                day: d.name.clone(),
                slot: m.slot,
                name: m.recipe.name.clone(),
                main_protein: variety::dominant_protein(&m.recipe, db),
                kcal: m.recipe.nutrition.per_serving.calories.round(),
                protein_g: (m.recipe.nutrition.per_serving.protein_g * 10.0).round() / 10.0,
                repeat: m.repeat,
            })
        })
        .collect()
}

/// Score a generated plan. Pure: everything comes from the plan and its inputs.
pub fn score(plan: &WeekPlan, scenario: &Scenario, db: &dyn NutritionSource, latency_s: f64, usage: Option<UsageSnapshot>) -> Metrics {
    let mut m = Metrics { latency_s: (latency_s * 10.0).round() / 10.0, ..Default::default() };
    if let Some(u) = usage {
        m.calls = Some(u.calls);
        m.input_tokens = Some(u.input_tokens);
        m.output_tokens = Some(u.output_tokens);
        m.invalid_responses = Some(u.invalid_responses);
    }

    // Variety, from the written recipes.
    let mut labels = Vec::new();
    for d in &plan.days {
        for (j, meal) in d.meals.iter().enumerate() {
            labels.push(Labeled { slot: j, day: d.index, protein: variety::dominant_protein(&meal.recipe, db) });
        }
    }
    m.meals = labels.len();
    m.repeats = plan.days.iter().flat_map(|d| &d.meals).filter(|x| x.repeat).count();
    let mut week: BTreeMap<&str, usize> = BTreeMap::new();
    let mut per_day: BTreeMap<(usize, &str), usize> = BTreeMap::new();
    for l in &labels {
        if let Some(p) = &l.protein {
            *week.entry(p).or_default() += 1;
            *per_day.entry((l.day, p)).or_default() += 1;
        }
    }
    m.distinct_proteins = week.len();
    m.max_protein_per_day = per_day.values().copied().max().unwrap_or(0);
    if let Some((p, n)) = week.iter().max_by_key(|(_, n)| **n) {
        m.max_protein_per_week = *n;
        m.top_protein = Some(p.to_string());
    }
    let rules = VarietyRules::for_plan(plan.meal_slots.len(), plan.days.len());
    m.variety_violations = variety::cells_to_replace(&labels, rules).len();

    // Fit to daily targets.
    let t = &scenario.daily_targets;
    let mut kcal_err = Vec::new();
    let mut prot_err = Vec::new();
    for d in &plan.days {
        let kcal: f64 = d.meals.iter().map(|x| x.recipe.nutrition.per_serving.calories).sum();
        let prot: f64 = d.meals.iter().map(|x| x.recipe.nutrition.per_serving.protein_g).sum();
        kcal_err.push(((kcal - t.calories) / t.calories).abs() * 100.0);
        prot_err.push(((prot - t.protein_g) / t.protein_g).abs() * 100.0);
    }
    let mean = |v: &[f64]| if v.is_empty() { 0.0 } else { v.iter().sum::<f64>() / v.len() as f64 };
    let r1 = |v: f64| (v * 10.0).round() / 10.0;
    m.day_kcal_err_mean_pct = r1(mean(&kcal_err));
    m.day_kcal_err_max_pct = r1(kcal_err.iter().copied().fold(0.0, f64::max));
    m.day_protein_err_mean_pct = r1(mean(&prot_err));
    let good = plan
        .days
        .iter()
        .flat_map(|d| &d.meals)
        .filter(|x| matches!(x.recipe.target_check.status, TargetStatus::OnTarget | TargetStatus::NearTarget))
        .count();
    m.meals_on_or_near_target_pct = pct(good as f64, m.meals as f64);

    // Pantry use, shopping and data coverage.
    let lines: Vec<_> = plan.days.iter().flat_map(|d| &d.meals).filter(|x| !x.repeat).flat_map(|x| &x.recipe.ingredients).collect();
    let non_staple: Vec<_> = lines.iter().filter(|i| !i.pantry_staple).collect();
    m.pantry_use_pct = pct(non_staple.iter().filter(|i| !i.needs_shopping).count() as f64, non_staple.len() as f64);
    let mut to_buy: Vec<String> = lines.iter().filter(|i| i.needs_shopping).map(|i| i.name.clone()).collect();
    to_buy.sort();
    to_buy.dedup();
    m.to_buy_items = to_buy.len();
    let unverified: Vec<String> = lines.iter().filter(|i| i.nutrition_match.is_none()).map(|i| i.name.clone()).collect();
    m.unverified_line_pct = pct(unverified.len() as f64, lines.len() as f64);
    let mut u = unverified;
    u.sort();
    u.dedup();
    m.unverified_ingredients = u;
    m.nonstandard_names = plan.days.iter().flat_map(|d| &d.meals).filter(|x| check_dish_name(&x.recipe.name).is_err()).count();
    m
}

// ---------- judge ----------

/// Rubric scores from a second model, 1 (poor) to 5 (excellent).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(title = "judge_scores")]
pub struct JudgeScores {
    /// Every dish is a real, established dish under its usual name.
    pub real_dishes: u8,
    /// The week reads like a sensible home menu for this person and cuisine.
    pub coherence: u8,
    /// Main proteins, dish types and flavours vary across meals and days.
    pub variety: u8,
    /// Realistic for a home cook: time, effort, ingredient reuse, shopping.
    pub practicality: u8,
    /// Specific problems, each naming the day and dish.
    pub issues: Vec<String>,
}

pub const JUDGE_SYSTEM: &str = "You are a strict reviewer of home meal plans. Score each criterion from 1 (poor) to 5 (excellent) using the rubric. \
Be specific in `issues`: name the day and dish. Do not reward length or polish. Respond with JSON only.";

pub fn judge_prompt(scenario: &Scenario, cells: &[CellRecord]) -> String {
    let p = &scenario.preferences;
    let menu: Vec<String> = cells
        .iter()
        .map(|c| format!("{} {}: {} (main protein: {})", c.day, c.slot.label(), c.name, c.main_protein.as_deref().unwrap_or("none")))
        .collect();
    format!(
        "PERSON: {}\nDiet: {}. Cuisines: {}. Pantry: {}. Max cooking time per meal: {} min. Daily target: {:.0} kcal, {:.0} g protein.\n\nMENU:\n{}\n\n\
RUBRIC:\n- real_dishes: 5 = every dish is an established dish under its usual name; 1 = several invented or oddly named dishes.\n\
- coherence: 5 = reads like a sensible week of home meals for this person and cuisine; 1 = clashing or implausible combinations.\n\
- variety: 5 = main proteins and dish types rotate, no protein twice in one day; 1 = the same ingredient dominates.\n\
- practicality: 5 = realistic for the time limit and a home kitchen, with sensible reuse; 1 = unrealistic.\n\
Return scores and a list of specific issues.",
        scenario.description,
        p.diet.describe(),
        p.effective_cuisines().iter().map(|c| c.label()).collect::<Vec<_>>().join(", "),
        p.ingredients.join(", "),
        p.max_cook_minutes,
        scenario.daily_targets.calories,
        scenario.daily_targets.protein_g,
        menu.join("\n"),
    )
}

pub async fn judge<B: CompletionBackend>(backend: &B, scenario: &Scenario, cells: &[CellRecord]) -> Result<JudgeScores, GenerationError> {
    let call = LlmCall { preamble: JUDGE_SYSTEM.into(), prompt: judge_prompt(scenario, cells), schema: response_schema::<JudgeScores>() };
    let text = backend.complete(call).await?;
    let mut s: JudgeScores = parse_response(&text)?;
    for v in [&mut s.real_dishes, &mut s.coherence, &mut s.variety, &mut s.practicality] {
        *v = (*v).clamp(1, 5);
    }
    Ok(s)
}

// ---------- scorecard and comparison ----------

/// Numeric metrics shown in scorecards, with whether lower is better.
pub const SCORECARD: &[(&str, bool)] = &[
    ("max_protein_per_day", true),
    ("max_protein_per_week", true),
    ("variety_violations", true),
    ("distinct_proteins", false),
    ("repeats", true),
    ("day_kcal_err_mean_pct", true),
    ("day_protein_err_mean_pct", true),
    ("meals_on_or_near_target_pct", false),
    ("pantry_use_pct", false),
    ("to_buy_items", true),
    ("unverified_line_pct", true),
    ("nonstandard_names", true),
    ("latency_s", true),
    ("calls", true),
    ("output_tokens", true),
    ("judge_real_dishes", false),
    ("judge_coherence", false),
    ("judge_variety", false),
    ("judge_practicality", false),
];

/// A metric by name as a number (missing values are `None`).
pub fn metric(m: &Metrics, name: &str) -> Option<f64> {
    let j = m.judge.as_ref();
    Some(match name {
        "max_protein_per_day" => m.max_protein_per_day as f64,
        "max_protein_per_week" => m.max_protein_per_week as f64,
        "variety_violations" => m.variety_violations as f64,
        "distinct_proteins" => m.distinct_proteins as f64,
        "repeats" => m.repeats as f64,
        "day_kcal_err_mean_pct" => m.day_kcal_err_mean_pct,
        "day_protein_err_mean_pct" => m.day_protein_err_mean_pct,
        "meals_on_or_near_target_pct" => m.meals_on_or_near_target_pct,
        "pantry_use_pct" => m.pantry_use_pct,
        "to_buy_items" => m.to_buy_items as f64,
        "unverified_line_pct" => m.unverified_line_pct,
        "nonstandard_names" => m.nonstandard_names as f64,
        "latency_s" => m.latency_s,
        "calls" => m.calls? as f64,
        "output_tokens" => m.output_tokens? as f64,
        "judge_real_dishes" => j?.real_dishes as f64,
        "judge_coherence" => j?.coherence as f64,
        "judge_variety" => j?.variety as f64,
        "judge_practicality" => j?.practicality as f64,
        _ => return None,
    })
}

/// Mean of each scorecard metric across successful runs.
pub fn means(records: &[RunRecord]) -> BTreeMap<String, f64> {
    let mut out = BTreeMap::new();
    for (name, _) in SCORECARD {
        let vals: Vec<f64> = records.iter().filter_map(|r| r.metrics.as_ref()).filter_map(|m| metric(m, name)).collect();
        if !vals.is_empty() {
            out.insert(name.to_string(), (vals.iter().sum::<f64>() / vals.len() as f64 * 10.0).round() / 10.0);
        }
    }
    out
}

fn fmt(v: Option<f64>) -> String {
    v.map(|x| if x.fract() == 0.0 { format!("{x:.0}") } else { format!("{x:.1}") }).unwrap_or_else(|| "–".into())
}

/// Markdown scorecard: one row per run, then the means.
pub fn scorecard(records: &[RunRecord]) -> String {
    let cols = [
        ("max_protein_per_day", "max/day"),
        ("max_protein_per_week", "max/wk"),
        ("variety_violations", "variety"),
        ("distinct_proteins", "proteins"),
        ("day_kcal_err_mean_pct", "kcal err%"),
        ("day_protein_err_mean_pct", "prot err%"),
        ("pantry_use_pct", "pantry%"),
        ("unverified_line_pct", "unverified%"),
        ("latency_s", "secs"),
        ("output_tokens", "out tok"),
        ("judge_variety", "J variety"),
        ("judge_coherence", "J coherence"),
    ];
    let mut s = String::new();
    s.push_str(&format!("| scenario | top protein | {} |\n", cols.iter().map(|c| c.1).collect::<Vec<_>>().join(" | ")));
    s.push_str(&format!("|---|---|{}\n", "---|".repeat(cols.len())));
    for r in records {
        match &r.metrics {
            Some(m) => s.push_str(&format!(
                "| {}{} | {} | {} |\n",
                r.scenario,
                if r.repeat > 0 { format!(" #{}", r.repeat + 1) } else { String::new() },
                m.top_protein.as_deref().unwrap_or("–"),
                cols.iter().map(|(k, _)| fmt(metric(m, k))).collect::<Vec<_>>().join(" | ")
            )),
            None => s.push_str(&format!("| {} | error: {} |\n", r.scenario, r.error.as_deref().unwrap_or("unknown").replace('|', "/"))),
        }
    }
    let means = means(records);
    s.push_str(&format!("| **mean** | | {} |\n", cols.iter().map(|(k, _)| fmt(means.get(*k).copied())).collect::<Vec<_>>().join(" | ")));
    let failed = records.iter().filter(|r| r.metrics.is_none()).count();
    if failed > 0 {
        s.push_str(&format!("\n{failed} of {} runs failed.\n", records.len()));
    }
    s
}

/// Side-by-side means of two runs, marking which side is better per metric.
/// Only scenarios present in both runs are compared.
pub fn compare(a_name: &str, a: &[RunRecord], b_name: &str, b: &[RunRecord]) -> String {
    let ids = |r: &[RunRecord]| r.iter().map(|x| x.scenario.clone()).collect::<std::collections::BTreeSet<_>>();
    let common: std::collections::BTreeSet<String> = ids(a).intersection(&ids(b)).cloned().collect();
    let a: Vec<RunRecord> = a.iter().filter(|r| common.contains(&r.scenario)).cloned().collect();
    let b: Vec<RunRecord> = b.iter().filter(|r| common.contains(&r.scenario)).cloned().collect();
    let (a, b) = (a.as_slice(), b.as_slice());
    let (ma, mb) = (means(a), means(b));
    let mut s = format!("Compared on {} shared scenario(s): {}.\n\n", common.len(), common.iter().cloned().collect::<Vec<_>>().join(", "));
    s.push_str(&format!("| metric | {a_name} | {b_name} | change |\n|---|---|---|---|\n"));
    for (name, lower_better) in SCORECARD {
        let (x, y) = (ma.get(*name).copied(), mb.get(*name).copied());
        if x.is_none() && y.is_none() {
            continue;
        }
        let change = match (x, y) {
            (Some(x), Some(y)) if (y - x).abs() < 1e-9 => "same".to_string(),
            (Some(x), Some(y)) => {
                let better = if *lower_better { y < x } else { y > x };
                format!("{}{:.1} ({})", if y > x { "+" } else { "" }, y - x, if better { "better" } else { "worse" })
            }
            _ => "–".into(),
        };
        s.push_str(&format!("| {name} | {} | {} | {change} |\n", fmt(x), fmt(y)));
    }
    let fails = |r: &[RunRecord]| r.iter().filter(|x| x.metrics.is_none()).count();
    s.push_str(&format!("| failed runs | {} | {} | |\n", fails(a), fails(b)));
    s
}

/// Ingredients without nutrition data across runs, most frequent first.
pub fn missing_ingredients(records: &[RunRecord]) -> Vec<(String, usize)> {
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for m in records.iter().filter_map(|r| r.metrics.as_ref()) {
        for i in &m.unverified_ingredients {
            *counts.entry(i.clone()).or_default() += 1;
        }
    }
    let mut v: Vec<(String, usize)> = counts.into_iter().collect();
    v.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    v
}
