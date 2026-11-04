//! Week variety: how often one main protein may appear, and the checks that
//! enforce it on the planner's labels and on the written recipes.

use std::collections::BTreeMap;

use crate::nutrition::{Category, NutritionSource};
use crate::recipes::model::{MealSlot, Recipe, DAY_NAMES};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VarietyRules {
    pub max_per_day: usize,
    pub max_per_week: usize,
}

impl VarietyRules {
    /// Once a day; per week roughly one meal in six, never below two.
    /// 14 meals -> 3, 21 -> 4, 28 -> 5.
    pub fn for_plan(slots: usize, days: usize) -> Self {
        let meals = (slots * days) as f64;
        Self { max_per_day: 1, max_per_week: ((meals / 6.0).ceil() as usize).max(2) }
    }
}

/// Labels that mean "no main protein", so they never count against the rules.
const EXEMPT: &[&str] = &["", "none", "n/a", "na", "no protein", "vegetables", "vegetable", "mixed vegetables", "veggies", "fruit", "fruits"];

/// Names that group several dataset records or common words into one source.
const FAMILY: &[(&str, &str)] = &[
    ("chicken breast", "chicken"),
    ("chicken thigh", "chicken"),
    ("greek yogurt", "yogurt"),
    ("chole", "chickpeas"),
    ("kabuli chana", "chickpeas"),
    ("besan", "chickpea flour"),
    ("gram flour", "chickpea flour"),
    ("soya", "soy chunks"),
    ("red lentils", "lentils"),
    ("dal", "lentils"),
    ("dals", "lentils"),
];

/// Canonical key for a main-protein label, or `None` when the dish has none.
pub fn protein_key(raw: &str, db: &dyn NutritionSource) -> Option<String> {
    let cleaned: String = raw.trim().to_lowercase().split_whitespace().collect::<Vec<_>>().join(" ");
    if EXEMPT.contains(&cleaned.as_str()) {
        return None;
    }
    let name = db.lookup(&cleaned).map(|r| r.name.clone()).unwrap_or(cleaned);
    Some(FAMILY.iter().find(|(from, _)| *from == name).map(|(_, to)| to.to_string()).unwrap_or(name))
}

/// The ingredient supplying the most protein, from the calculated nutrition
/// lines, limited to protein-type categories. `None` when that ingredient adds
/// under 6 g protein per serving (the dish has no real protein centre).
pub fn dominant_protein(recipe: &Recipe, db: &dyn NutritionSource) -> Option<String> {
    let servings = recipe.servings.max(1) as f64;
    recipe
        .nutrition
        .lines
        .iter()
        .filter_map(|l| {
            let record = db.lookup(l.matched_record.as_deref()?)?;
            let protein_type = matches!(record.category, Category::Protein | Category::Legume | Category::Dairy | Category::Nut | Category::Seed);
            let per_serving = l.macros?.protein_g / servings;
            (protein_type && per_serving >= 6.0).then(|| (record.name.clone(), per_serving))
        })
        .max_by(|a, b| a.1.total_cmp(&b.1))
        .and_then(|(name, _)| protein_key(&name, db))
}

/// One meal cell's protein label, addressed by slot index and day.
#[derive(Debug, Clone, PartialEq)]
pub struct Labeled {
    pub slot: usize,
    pub day: usize,
    pub protein: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Violation {
    /// Same protein twice or more in one day.
    SameDay { protein: String, day: usize, cells: Vec<(usize, usize)> },
    /// More than the weekly cap.
    OverWeek { protein: String, count: usize, cells: Vec<(usize, usize)> },
}

/// Every rule broken by `cells`, with the cells involved in time order.
pub fn check(cells: &[Labeled], rules: VarietyRules) -> Vec<Violation> {
    let mut by_protein: BTreeMap<&str, Vec<(usize, usize)>> = BTreeMap::new();
    for c in cells {
        if let Some(p) = &c.protein {
            by_protein.entry(p.as_str()).or_default().push((c.slot, c.day));
        }
    }
    let mut out = Vec::new();
    for (protein, mut list) in by_protein {
        list.sort_by_key(|&(slot, day)| (day, slot));
        let mut by_day: BTreeMap<usize, Vec<(usize, usize)>> = BTreeMap::new();
        for &(slot, day) in &list {
            by_day.entry(day).or_default().push((slot, day));
        }
        for (day, same) in by_day {
            if same.len() > rules.max_per_day {
                out.push(Violation::SameDay { protein: protein.to_string(), day, cells: same });
            }
        }
        if list.len() > rules.max_per_week {
            out.push(Violation::OverWeek { protein: protein.to_string(), count: list.len(), cells: list });
        }
    }
    out
}

/// The smallest set of cells to replace so the rules hold: later same-day
/// duplicates first, then the latest occurrences beyond the weekly cap.
pub fn cells_to_replace(cells: &[Labeled], rules: VarietyRules) -> Vec<(usize, usize)> {
    let mut drop: Vec<(usize, usize)> = Vec::new();
    for v in check(cells, rules) {
        if let Violation::SameDay { cells: same, .. } = v {
            drop.extend(same.into_iter().skip(rules.max_per_day));
        }
    }
    // Recount without the cells already dropped.
    let remaining: Vec<Labeled> = cells.iter().filter(|c| !drop.contains(&(c.slot, c.day))).cloned().collect();
    for v in check(&remaining, rules) {
        if let Violation::OverWeek { cells: list, .. } = v {
            let excess = list.len() - rules.max_per_week;
            drop.extend(list.into_iter().rev().take(excess));
        }
    }
    drop.sort_unstable();
    drop.dedup();
    drop
}

/// Plain-language feedback for the planner naming every broken rule.
pub fn describe(violations: &[Violation], slots: &[MealSlot], rules: VarietyRules) -> String {
    let cell =
        |(slot, day): (usize, usize)| format!("{} {}", &DAY_NAMES[day][..3], slots.get(slot).map(|s| s.label().to_lowercase()).unwrap_or_default());
    let parts: Vec<String> = violations
        .iter()
        .map(|v| match v {
            Violation::SameDay { protein, day, cells } => format!(
                "{protein} is the main protein of {} meals on {} ({}); use it at most once a day",
                cells.len(),
                DAY_NAMES[*day],
                cells.iter().map(|c| cell(*c)).collect::<Vec<_>>().join(", ")
            ),
            Violation::OverWeek { protein, count, cells } => format!(
                "{protein} is the main protein {count} times this week ({}); the maximum is {}",
                cells.iter().map(|c| cell(*c)).collect::<Vec<_>>().join(", "),
                rules.max_per_week
            ),
        })
        .collect();
    format!("Variety rules broken: {}. Replace those dishes with ones built on other protein sources.", parts.join("; "))
}

/// Proteins a replacement for (`slot`, `day`) must avoid: ones already used
/// that day and ones at the weekly cap, ignoring the cell being replaced.
pub fn forbidden_for(cells: &[Labeled], slot: usize, day: usize, rules: VarietyRules) -> Vec<String> {
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    let mut today: Vec<String> = Vec::new();
    for c in cells.iter().filter(|c| !(c.slot == slot && c.day == day)) {
        if let Some(p) = &c.protein {
            *counts.entry(p.as_str()).or_default() += 1;
            if c.day == day {
                today.push(p.clone());
            }
        }
    }
    let mut out: Vec<String> = counts.into_iter().filter(|(_, n)| *n >= rules.max_per_week).map(|(p, _)| p.to_string()).collect();
    out.extend(today);
    out.sort();
    out.dedup();
    out
}
