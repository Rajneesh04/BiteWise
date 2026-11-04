//! Deterministic substitute candidates from the nutrition dataset. Used by the
//! demo generator and as a fallback when a live model offers nothing usable.

use crate::ai::DraftSubstitute;
use crate::nutrition::units::{from_grams, round_quantity, to_grams};
use crate::nutrition::{Category, DietClass, NutritionSource, Unit};
use crate::validation::safety::{check_ingredient, ExclusionSet, IngredientSafety};

fn compatible(a: Category, b: Category) -> bool {
    use Category::*;
    a == b || matches!((a, b), (Protein, Legume) | (Legume, Protein) | (Nut, Seed) | (Seed, Nut) | (Protein, Dairy) | (Dairy, Protein))
}

pub struct CandidateQuery<'a> {
    pub ingredient: &'a str,
    pub quantity: f64,
    pub unit: Unit,
    pub user_ingredients: &'a [String],
    pub recipe_ingredients: &'a [String],
    pub exclusions: &'a ExclusionSet,
    pub diet: DietClass,
    pub limit: usize,
}

pub fn dataset_candidates(db: &dyn NutritionSource, q: &CandidateQuery) -> Vec<DraftSubstitute> {
    let Some(original) = db.lookup(q.ingredient) else { return Vec::new() };
    let Ok(grams) = to_grams(q.quantity, q.unit, original) else { return Vec::new() };
    let original_protein = original.per_100g.protein_g * grams / 100.0;
    let user_has = |name: &str| q.user_ingredients.iter().any(|u| db.lookup(u).is_some_and(|r| r.name == name));
    let in_recipe = |name: &str| q.recipe_ingredients.iter().any(|u| db.lookup(u).is_some_and(|r| r.name == name));

    let mut scored: Vec<(i64, DraftSubstitute)> = db
        .records()
        .iter()
        .filter(|r| r.name != original.name && compatible(original.category, r.category))
        .filter(|r| r.allows_diet(q.diet) && !in_recipe(&r.name))
        .filter(|r| !matches!(check_ingredient(&r.name, db, q.exclusions), IngredientSafety::Violates(_)))
        .filter(|r| !matches!(r.name.as_str(), "water" | "salt"))
        .map(|r| {
            // Protein-rich swaps keep protein roughly constant; others keep weight.
            let target_grams = if matches!(original.category, Category::Protein | Category::Legume) && r.per_100g.protein_g > 1.0 {
                (original_protein / r.per_100g.protein_g * 100.0).clamp(grams * 0.5, grams * 2.0)
            } else {
                grams
            };
            // Countable items with no density (eggs, tortillas) read better in pieces.
            let unit = if r.grams_per_piece.is_some() && r.density_g_per_ml.is_none() { Unit::Piece } else { q.unit };
            let (quantity, unit) = match from_grams(target_grams, unit, r) {
                Some(v) if unit != Unit::G => (round_quantity(v, unit), unit),
                _ => (round_quantity(target_grams, Unit::G), Unit::G),
            };
            let have = user_has(&r.name);
            let protein_after = r.per_100g.protein_g * target_grams / 100.0;
            let mut reason = if have { "You already have it".to_string() } else { format!("Similar {}", category_label(r.category)) };
            let dp = protein_after - original_protein;
            if dp.abs() >= 2.0 {
                reason.push_str(&format!("; {:+.0} g protein for the recipe", dp));
            }
            let mut score: i64 = if have { 100 } else { 0 };
            if r.category == original.category {
                score += 20;
            }
            score -= ((r.per_100g.calories - original.per_100g.calories).abs() / 20.0) as i64;
            (score, DraftSubstitute { name: r.name.clone(), quantity, unit, reason })
        })
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.name.cmp(&b.1.name)));
    scored.into_iter().take(q.limit).map(|(_, s)| s).collect()
}

/// Plain-language name of an ingredient group, for substitute reasons.
pub fn category_label(c: Category) -> &'static str {
    match c {
        Category::Grain => "grain",
        Category::Legume => "legume",
        Category::Protein => "protein",
        Category::Dairy => "dairy",
        Category::Fat => "fat",
        Category::Vegetable => "vegetable",
        Category::Aromatic => "aromatic",
        Category::Fruit => "fruit",
        Category::Herb => "herb",
        Category::Nut => "nut",
        Category::Seed => "seed",
        Category::Condiment => "condiment",
        Category::Spice => "spice",
    }
}
