//! Serving-count scaling. Quantities are per recipe; per-serving nutrition is
//! invariant under scaling.

use crate::nutrition::units::round_quantity;
use crate::nutrition::QuantifiedIngredient;

/// Scale whole-recipe quantities from `from_servings` to `to_servings`.
pub fn scale_quantities(lines: &[QuantifiedIngredient], from_servings: u32, to_servings: u32) -> Vec<QuantifiedIngredient> {
    let factor = to_servings.max(1) as f64 / from_servings.max(1) as f64;
    scale_by(lines, factor)
}

/// Multiply every quantity by `factor`, rounding to kitchen-friendly values.
pub fn scale_by(lines: &[QuantifiedIngredient], factor: f64) -> Vec<QuantifiedIngredient> {
    lines
        .iter()
        .map(|l| QuantifiedIngredient {
            name: l.name.clone(),
            quantity: round_quantity(l.quantity * factor, l.unit),
            unit: l.unit,
        })
        .collect()
}
