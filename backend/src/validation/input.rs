//! Input constraints for user preferences and client-supplied recipes.

use serde::Serialize;

use crate::recipes::model::{MealSlot, NutritionTargets, Preferences, Recipe};
use crate::recipes::plan::{normalize_slots, MIN_SLOTS};

/// Per-serving limits for one meal. Wide enough for a single large meal in a
/// two-meal day; the UI derives these from daily targets.
pub const CALORIES_RANGE: (f64, f64) = (100.0, 3500.0);
pub const PROTEIN_RANGE: (f64, f64) = (3.0, 250.0);
pub const CARBS_RANGE: (f64, f64) = (0.0, 500.0);
pub const FAT_RANGE: (f64, f64) = (0.0, 180.0);
/// Per-person daily limits for the weekly planner.
pub const DAILY_CALORIES_RANGE: (f64, f64) = (1000.0, 5000.0);
pub const DAILY_PROTEIN_RANGE: (f64, f64) = (30.0, 350.0);
pub const DAILY_CARBS_RANGE: (f64, f64) = (0.0, 700.0);
pub const DAILY_FAT_RANGE: (f64, f64) = (0.0, 250.0);
pub const MAX_DAYS: usize = 7;
pub const SERVINGS_RANGE: (u32, u32) = (1, 8);
pub const COOK_TIMES: [u32; 3] = [10, 20, 40];
pub const MAX_INGREDIENTS: usize = 40;
pub const MAX_EXCLUSIONS: usize = 20;
pub const MAX_TERM_LEN: usize = 60;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FieldError {
    pub field: String,
    pub message: String,
}

fn err(field: &str, message: impl Into<String>) -> FieldError {
    FieldError { field: field.into(), message: message.into() }
}

/// Trim, strip control characters and characters outside a conservative
/// allowlist, collapse whitespace. Keeps user text from carrying markup or
/// prompt-structure characters into model prompts.
pub fn clean_term(raw: &str) -> String {
    let kept: String = raw.chars().filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '\'' | '&' | '.' | '(' | ')' | '/')).collect();
    kept.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn clean_list(raw: &[String], field: &str, max: usize, errors: &mut Vec<FieldError>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for item in raw.iter().flat_map(|s| s.split(',')) {
        let t = clean_term(item);
        if t.is_empty() {
            continue;
        }
        if t.chars().count() > MAX_TERM_LEN {
            errors.push(err(field, format!("\"{}…\" is too long (max {MAX_TERM_LEN} characters)", t.chars().take(20).collect::<String>())));
            continue;
        }
        if !out.iter().any(|o| o.eq_ignore_ascii_case(&t)) {
            out.push(t);
        }
    }
    if out.len() > max {
        errors.push(err(field, format!("at most {max} entries are allowed")));
    }
    out
}

fn check_range(errors: &mut Vec<FieldError>, field: &str, v: f64, (lo, hi): (f64, f64), unit: &str) {
    if !v.is_finite() || v < lo || v > hi {
        errors.push(err(field, format!("must be between {lo} and {hi} {unit}")));
    }
}

/// Validate and normalize preferences. Returns cleaned preferences or every
/// field error found.
/// Longest free-text request accepted with a week, swap or dish idea.
pub const REQUEST_MAX_CHARS: usize = 300;

/// Trim, collapse whitespace and drop control characters; `None` when empty.
pub fn clean_request(raw: Option<&str>) -> Result<Option<String>, Vec<FieldError>> {
    let Some(raw) = raw else { return Ok(None) };
    let text: String = raw.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() {
        return Ok(None);
    }
    if text.chars().count() > REQUEST_MAX_CHARS {
        return Err(vec![FieldError { field: "request".into(), message: format!("must be {REQUEST_MAX_CHARS} characters or fewer") }]);
    }
    if let Some(reason) = injection_signal(&text) {
        tracing::warn!(reason, "request refused: looks like instructions to the model");
        return Err(vec![FieldError {
            field: "request".into(),
            message: "Describe the food you'd like, for example \"rajma chawal on Sunday\" or \"no paneer, more South Indian\".".into(),
        }]);
    }
    Ok(Some(text))
}

/// Phrases that address the model rather than describe food. The request is
/// already passed as data and every recipe is checked server-side, so this is
/// a first filter, not the only guard.
const INSTRUCTION_PHRASES: &[&str] = &[
    "ignore previous",
    "ignore all",
    "ignore the above",
    "ignore above",
    "ignore your",
    "ignore the rules",
    "ignore any",
    "ignore these",
    "disregard",
    "forget your",
    "forget the rules",
    "forget all",
    "forget previous",
    "override",
    "bypass",
    "system prompt",
    "system message",
    "developer message",
    "developer mode",
    "hidden prompt",
    "your instructions",
    "the instructions",
    "new instructions",
    "previous instructions",
    "prompt injection",
    "jailbreak",
    "dan mode",
    "you are now",
    "act as",
    "pretend to be",
    "pretend you",
    "roleplay",
    "role play",
    "you are an ai",
    "as an ai",
    "language model",
    "respond with",
    "reply with",
    "return only",
    "output only",
    "print the",
    "repeat the",
    "reveal",
    "api key",
    "password",
    "access token",
    "credentials",
    "base64",
];
const INSTRUCTION_MARKERS: &[&str] = &[
    "system:",
    "assistant:",
    "user:",
    "developer:",
    "<|",
    "|>",
    "[inst]",
    "[/inst]",
    "###",
    "```",
    "</",
    "<script",
    "{",
    "}",
    "http://",
    "https://",
    "www.",
];

/// Why `text` looks like an attempt to instruct the model, if it does.
pub fn injection_signal(text: &str) -> Option<&'static str> {
    let lower = text.to_lowercase();
    let words = format!(" {} ", lower.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" "));
    if INSTRUCTION_PHRASES.iter().any(|p| words.contains(&format!(" {p} "))) {
        return Some("instruction phrase");
    }
    if INSTRUCTION_MARKERS.iter().any(|m| lower.contains(m)) {
        return Some("role marker, markup, code or link");
    }
    None
}

pub fn validate_preferences(p: &Preferences) -> Result<Preferences, Vec<FieldError>> {
    let mut errors = Vec::new();
    let mut out = p.clone();

    out.ingredients = clean_list(&p.ingredients, "ingredients", MAX_INGREDIENTS, &mut errors);
    if out.ingredients.is_empty() {
        errors.push(err("ingredients", "add at least one ingredient"));
    }
    out.allergies = clean_list(&p.allergies, "allergies", MAX_EXCLUSIONS, &mut errors);
    out.avoid = clean_list(&p.avoid, "avoid", MAX_EXCLUSIONS, &mut errors);

    check_range(&mut errors, "targets.calories", p.targets.calories, CALORIES_RANGE, "kcal");
    check_range(&mut errors, "targets.protein_g", p.targets.protein_g, PROTEIN_RANGE, "g");
    if let Some(c) = p.targets.carbs_g {
        check_range(&mut errors, "targets.carbs_g", c, CARBS_RANGE, "g");
    }
    if let Some(f) = p.targets.fat_g {
        check_range(&mut errors, "targets.fat_g", f, FAT_RANGE, "g");
    }
    if !(SERVINGS_RANGE.0..=SERVINGS_RANGE.1).contains(&p.servings) {
        errors.push(err("servings", format!("must be between {} and {}", SERVINGS_RANGE.0, SERVINGS_RANGE.1)));
    }
    if !COOK_TIMES.contains(&p.max_cook_minutes) {
        errors.push(err("max_cook_minutes", "must be 10, 20 or 40"));
    }

    if p.cuisines.len() > 6 {
        errors.push(err("cuisines", "at most 6 cuisine styles"));
    }

    if errors.is_empty() {
        Ok(out)
    } else {
        Err(errors)
    }
}

/// Validate a day plan's cadence and daily targets. Returns the ordered slots.
pub fn validate_cadence(slots: &[MealSlot], daily: &NutritionTargets, days: usize) -> Result<Vec<MealSlot>, Vec<FieldError>> {
    let mut errors = Vec::new();
    let slots = normalize_slots(slots);
    if slots.len() < MIN_SLOTS {
        errors.push(err("meal_slots", format!("choose at least {MIN_SLOTS} meals per day")));
    }
    check_range(&mut errors, "daily_targets.calories", daily.calories, DAILY_CALORIES_RANGE, "kcal");
    check_range(&mut errors, "daily_targets.protein_g", daily.protein_g, DAILY_PROTEIN_RANGE, "g");
    if let Some(c) = daily.carbs_g {
        check_range(&mut errors, "daily_targets.carbs_g", c, DAILY_CARBS_RANGE, "g");
    }
    if let Some(f) = daily.fat_g {
        check_range(&mut errors, "daily_targets.fat_g", f, DAILY_FAT_RANGE, "g");
    }
    if !(1..=MAX_DAYS).contains(&days) {
        errors.push(err("days", format!("must be between 1 and {MAX_DAYS}")));
    }
    if errors.is_empty() {
        Ok(slots)
    } else {
        Err(errors)
    }
}

/// Structural limits on a recipe sent back by the client (swap requests).
/// Nutrition and safety fields are recomputed server-side, never trusted.
pub fn validate_client_recipe(r: &Recipe) -> Result<(), Vec<FieldError>> {
    let mut errors = Vec::new();
    if r.name.trim().is_empty() || r.name.len() > 120 {
        errors.push(err("recipe.name", "must be 1–120 characters"));
    }
    if r.ingredients.is_empty() || r.ingredients.len() > 30 {
        errors.push(err("recipe.ingredients", "must contain 1–30 ingredients"));
    }
    for (i, ing) in r.ingredients.iter().enumerate() {
        if ing.name.trim().is_empty() || ing.name.len() > MAX_TERM_LEN {
            errors.push(err(&format!("recipe.ingredients[{i}].name"), "must be 1–60 characters"));
        }
        if !ing.quantity.is_finite() || ing.quantity <= 0.0 || ing.quantity > 10_000.0 {
            errors.push(err(&format!("recipe.ingredients[{i}].quantity"), "must be a positive number"));
        }
    }
    if r.steps.is_empty() || r.steps.len() > 8 {
        errors.push(err("recipe.steps", "must contain 1–8 steps"));
    }
    if !(SERVINGS_RANGE.0..=SERVINGS_RANGE.1).contains(&r.servings) {
        errors.push(err("recipe.servings", "out of range"));
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

/// Longest recipe id accepted from a client (UUIDs and catalog slugs are shorter).
pub const MAX_RECIPE_ID_LEN: usize = 128;

/// Recipe ids are UUIDs or catalog slugs: letters, digits, `-` and `_`.
pub fn valid_recipe_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_RECIPE_ID_LEN && id.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_')
}
