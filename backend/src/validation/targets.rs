//! Nutrition-target feasibility and per-recipe target checks.

use crate::nutrition::calc::top_calorie_source;
use crate::nutrition::{NutritionReport, NutritionStatus};
use crate::recipes::model::{NutritionTargets, TargetCheck, TargetPriority, TargetStatus};

#[derive(Debug, Clone, PartialEq)]
pub struct RequestAssessment {
    pub infeasible: bool,
    pub warnings: Vec<String>,
}

/// Check whether the requested targets can be met together, independent of
/// any recipe. Uses Atwater factors: 4 kcal/g protein and carbs, 9 kcal/g fat.
pub fn assess_targets(t: &NutritionTargets) -> RequestAssessment {
    let mut warnings = Vec::new();
    let mut infeasible = false;
    let protein_kcal = t.protein_g * 4.0;

    if protein_kcal > t.calories {
        infeasible = true;
        warnings.push(format!(
            "{:.0} g protein alone is {:.0} kcal, more than the {:.0} kcal target. Recipes will miss one of the two targets.",
            t.protein_g, protein_kcal, t.calories
        ));
    } else if protein_kcal > t.calories * 0.6 {
        warnings.push(format!(
            "{:.0} g protein in {:.0} kcal means {:.0}% of energy from protein, which requires very lean protein sources. Expect recipes to land near, not on, both targets.",
            t.protein_g,
            t.calories,
            protein_kcal / t.calories * 100.0
        ));
    }

    if let (Some(c), Some(f)) = (t.carbs_g, t.fat_g) {
        let macro_kcal = protein_kcal + c * 4.0 + f * 9.0;
        let gap = (macro_kcal - t.calories) / t.calories;
        if gap.abs() > 0.2 {
            infeasible = true;
            warnings.push(format!(
                "Your protein, carb and fat targets add up to {:.0} kcal, but the calorie target is {:.0} kcal. They cannot all be met.",
                macro_kcal, t.calories
            ));
        }
    } else if let Some(c) = t.carbs_g.or(t.fat_g.map(|f| f * 9.0 / 4.0)) {
        let partial = protein_kcal + c * 4.0;
        if partial > t.calories * 1.1 {
            infeasible = true;
            warnings.push(format!(
                "Protein plus your other macro target already exceeds {:.0} kcal.",
                t.calories
            ));
        }
    }
    RequestAssessment { infeasible, warnings }
}

/// Tolerances per priority: (calorie on-target %, protein on-target fraction).
fn tolerances(p: TargetPriority) -> (f64, f64) {
    match p {
        TargetPriority::Calories => (10.0, 0.75),
        TargetPriority::Protein => (25.0, 0.95),
        TargetPriority::Balance => (15.0, 0.9),
    }
}

pub fn check_recipe_targets(report: &NutritionReport, t: &NutritionTargets, request: &RequestAssessment) -> TargetCheck {
    if report.status == NutritionStatus::Unverifiable {
        return TargetCheck {
            status: TargetStatus::Unverifiable,
            calories_delta_pct: None,
            protein_delta_g: None,
            explanations: vec![format!(
                "Targets could not be checked: nutrition data is missing for {}.",
                report.unverified_ingredients.join(", ")
            )],
        };
    }
    let m = report.per_serving;
    let cal_pct = (m.calories - t.calories) / t.calories * 100.0;
    let protein_delta = m.protein_g - t.protein_g;
    let (cal_tol, prot_frac) = tolerances(t.priority);
    let mut explanations = Vec::new();

    let mut on = cal_pct.abs() <= cal_tol && m.protein_g >= t.protein_g * prot_frac;
    let mut near = cal_pct.abs() <= cal_tol * 2.0 && m.protein_g >= t.protein_g * (prot_frac - 0.15);

    for (label, target, actual, tol) in [
        ("Carbs", t.carbs_g, m.carbs_g, 0.25),
        ("Fat", t.fat_g, m.fat_g, 0.3),
    ] {
        if let Some(target) = target {
            let allowed = (target * tol).max(5.0);
            let delta = actual - target;
            if delta.abs() > allowed {
                on = false;
                if delta.abs() > allowed * 2.0 {
                    near = false;
                }
                explanations.push(format!(
                    "{label} are {:.0} g {} your {:.0} g target.",
                    delta.abs(),
                    if delta > 0.0 { "above" } else { "below" },
                    target
                ));
            }
        }
    }

    if cal_pct.abs() > cal_tol {
        let driver = if cal_pct > 0.0 {
            top_calorie_source(report)
                .map(|l| format!(", mostly from {}", l.name))
                .unwrap_or_default()
        } else {
            String::new()
        };
        explanations.push(format!(
            "Calories are {:.0}% {} the {:.0} kcal target{driver}.",
            cal_pct.abs(),
            if cal_pct > 0.0 { "above" } else { "below" },
            t.calories
        ));
    }
    if m.protein_g < t.protein_g * prot_frac {
        explanations.push(format!(
            "Protein is {:.0} g short of the {:.0} g target; the chosen ingredients are not protein-dense enough at this portion size.",
            -protein_delta, t.protein_g
        ));
    }
    if report.status == NutritionStatus::Partial {
        explanations.push(format!(
            "Totals exclude {}, so actual values may be slightly higher.",
            report.unverified_ingredients.join(", ")
        ));
    }

    let status = if request.infeasible {
        explanations.insert(0, "Your targets conflict with each other, so this recipe balances between them.".into());
        TargetStatus::Infeasible
    } else if on {
        TargetStatus::OnTarget
    } else if near {
        TargetStatus::NearTarget
    } else {
        TargetStatus::OffTarget
    };

    TargetCheck {
        status,
        calories_delta_pct: Some((cal_pct * 10.0).round() / 10.0),
        protein_delta_g: Some((protein_delta * 10.0).round() / 10.0),
        explanations,
    }
}
