//! Deterministic recipe nutrition from ingredient quantities.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::dataset::{Macros, NutritionSource};
use super::units::{to_grams, Unit};

/// One ingredient line with a standardized quantity, for the whole recipe.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct QuantifiedIngredient {
    pub name: String,
    pub quantity: f64,
    pub unit: Unit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum NutritionStatus {
    /// Every ingredient matched a nutrition record and converted to grams.
    Verified,
    /// Minor ingredients could not be matched; totals exclude them.
    Partial,
    /// Too much of the recipe is unmatched for the totals to be meaningful.
    Unverifiable,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct LineNutrition {
    pub name: String,
    /// Name of the matched nutrition record, if any.
    pub matched_record: Option<String>,
    pub grams: Option<f64>,
    /// Contribution to the whole recipe (all servings).
    pub macros: Option<Macros>,
    pub issue: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct NutritionReport {
    pub per_serving: Macros,
    pub total: Macros,
    pub servings: u32,
    pub status: NutritionStatus,
    /// Always true: values come from reference tables, not lab analysis.
    pub is_estimate: bool,
    pub unverified_ingredients: Vec<String>,
    pub lines: Vec<LineNutrition>,
    pub notes: Vec<String>,
}

/// Share of recipe weight (by known grams) that may be unmatched before the
/// totals are considered unverifiable.
const MAX_UNMATCHED_WEIGHT_SHARE: f64 = 0.15;

pub fn calculate(lines: &[QuantifiedIngredient], servings: u32, db: &dyn NutritionSource) -> NutritionReport {
    let servings = servings.max(1);
    let mut total = Macros::ZERO;
    let mut out_lines = Vec::with_capacity(lines.len());
    let mut unverified = Vec::new();
    let mut matched_grams = 0.0;
    let mut unmatched_grams = 0.0;
    let mut unmatched_unknown_weight = 0usize;

    for line in lines {
        let Some(record) = db.lookup(&line.name) else {
            unverified.push(line.name.clone());
            match line.unit {
                Unit::G => unmatched_grams += line.quantity,
                Unit::Kg => unmatched_grams += line.quantity * 1000.0,
                Unit::Ml => unmatched_grams += line.quantity,
                Unit::L => unmatched_grams += line.quantity * 1000.0,
                Unit::Pinch | Unit::Tsp => {} // negligible either way
                _ => unmatched_unknown_weight += 1,
            }
            out_lines.push(LineNutrition {
                name: line.name.clone(),
                matched_record: None,
                grams: None,
                macros: None,
                issue: Some("not in the nutrition dataset".into()),
            });
            continue;
        };
        match to_grams(line.quantity, line.unit, record) {
            Ok(grams) => {
                let m = record.macros_for_grams(grams);
                total += m;
                matched_grams += grams;
                out_lines.push(LineNutrition {
                    name: line.name.clone(),
                    matched_record: Some(record.name.clone()),
                    grams: Some(grams),
                    macros: Some(m.rounded()),
                    issue: None,
                });
            }
            Err(e) => {
                unverified.push(line.name.clone());
                unmatched_unknown_weight += 1;
                out_lines.push(LineNutrition {
                    name: line.name.clone(),
                    matched_record: Some(record.name.clone()),
                    grams: None,
                    macros: None,
                    issue: Some(e.to_string()),
                });
            }
        }
    }

    let mut notes = Vec::new();
    let status = if unverified.is_empty() {
        NutritionStatus::Verified
    } else if matched_grams <= 0.0
        || unmatched_grams / (matched_grams + unmatched_grams) > MAX_UNMATCHED_WEIGHT_SHARE
        || unmatched_unknown_weight > 1
    {
        notes.push(format!(
            "Nutrition could not be verified: no reliable data for {}.",
            unverified.join(", ")
        ));
        NutritionStatus::Unverifiable
    } else {
        notes.push(format!("Totals exclude {}, which is not in the nutrition dataset.", unverified.join(", ")));
        NutritionStatus::Partial
    };

    let per_serving = total.scale(1.0 / servings as f64);
    if status != NutritionStatus::Unverifiable && per_serving.calories > 0.0 {
        let implied = per_serving.atwater_calories();
        if (implied - per_serving.calories).abs() / per_serving.calories > 0.2 {
            notes.push("Macro-implied energy differs from listed calories by more than 20%.".into());
        }
    }

    NutritionReport {
        per_serving: per_serving.rounded(),
        total: total.rounded(),
        servings,
        status,
        is_estimate: true,
        unverified_ingredients: unverified,
        lines: out_lines,
        notes,
    }
}

/// The ingredient that contributes the most calories, for explanations.
pub fn top_calorie_source(report: &NutritionReport) -> Option<&LineNutrition> {
    report
        .lines
        .iter()
        .filter(|l| l.macros.is_some())
        .max_by(|a, b| {
            let ca = a.macros.map(|m| m.calories).unwrap_or(0.0);
            let cb = b.macros.map(|m| m.calories).unwrap_or(0.0);
            ca.total_cmp(&cb)
        })
}

/// Compare a model-supplied estimate with the computed value. Returns a note
/// when they disagree by more than 25%.
pub fn compare_with_model_estimate(computed: &Macros, model_calories: f64) -> Option<String> {
    if computed.calories <= 0.0 || !model_calories.is_finite() || model_calories <= 0.0 {
        return None;
    }
    let diff = (model_calories - computed.calories) / computed.calories;
    (diff.abs() > 0.25).then(|| {
        format!(
            "The model estimated {:.0} kcal per serving; ingredient-based calculation gives {:.0} kcal. The calculated figure is shown.",
            model_calories, computed.calories
        )
    })
}
