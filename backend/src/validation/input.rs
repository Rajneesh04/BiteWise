//! Input constraints for user preferences and client-supplied recipes.

use serde::Serialize;

use crate::recipes::model::{Preferences, Recipe};

pub const CALORIES_RANGE: (f64, f64) = (250.0, 1000.0);
pub const PROTEIN_RANGE: (f64, f64) = (10.0, 70.0);
pub const CARBS_RANGE: (f64, f64) = (0.0, 200.0);
pub const FAT_RANGE: (f64, f64) = (0.0, 100.0);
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
    let kept: String = raw
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '\'' | '&' | '.' | '(' | ')' | '/'))
        .collect();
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

    if errors.is_empty() { Ok(out) } else { Err(errors) }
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
    if errors.is_empty() { Ok(()) } else { Err(errors) }
}
