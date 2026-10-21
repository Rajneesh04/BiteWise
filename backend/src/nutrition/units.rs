//! Standardized quantities and unit conversion.
//!
//! All nutrition arithmetic happens in grams. Volume units convert through an
//! ingredient's density; `piece` converts through its typical piece weight.
//! Missing conversion data is reported, never guessed.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::dataset::IngredientRecord;

pub const ML_PER_TSP: f64 = 5.0;
pub const ML_PER_TBSP: f64 = 15.0;
pub const ML_PER_CUP: f64 = 240.0;
/// A pinch is treated as ~0.3 g. Only used for seasonings with negligible macros.
pub const GRAMS_PER_PINCH: f64 = 0.3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum Unit {
    G,
    Kg,
    Ml,
    L,
    Tsp,
    Tbsp,
    Cup,
    Piece,
    Pinch,
}

impl Unit {
    pub const ALL: [Unit; 9] = [
        Unit::G,
        Unit::Kg,
        Unit::Ml,
        Unit::L,
        Unit::Tsp,
        Unit::Tbsp,
        Unit::Cup,
        Unit::Piece,
        Unit::Pinch,
    ];

    /// Parse common spellings. Returns `None` for anything unrecognized.
    pub fn parse(raw: &str) -> Option<Unit> {
        let s = raw.trim().to_ascii_lowercase();
        let s = s.trim_end_matches('.');
        Some(match s {
            "g" | "gm" | "gms" | "gram" | "grams" | "gr" => Unit::G,
            "kg" | "kgs" | "kilogram" | "kilograms" => Unit::Kg,
            "ml" | "milliliter" | "milliliters" | "millilitre" | "millilitres" => Unit::Ml,
            "l" | "liter" | "liters" | "litre" | "litres" => Unit::L,
            "tsp" | "teaspoon" | "teaspoons" | "t" => Unit::Tsp,
            "tbsp" | "tablespoon" | "tablespoons" | "tbs" | "tbl" => Unit::Tbsp,
            "cup" | "cups" | "c" => Unit::Cup,
            "piece" | "pieces" | "pc" | "pcs" | "whole" | "unit" | "units" | "clove" | "cloves"
            | "each" | "item" | "items" | "nos" | "no" | "count" | "" => Unit::Piece,
            "pinch" | "pinches" | "dash" => Unit::Pinch,
            _ => return None,
        })
    }

    pub fn label(self) -> &'static str {
        match self {
            Unit::G => "g",
            Unit::Kg => "kg",
            Unit::Ml => "ml",
            Unit::L => "l",
            Unit::Tsp => "tsp",
            Unit::Tbsp => "tbsp",
            Unit::Cup => "cup",
            Unit::Piece => "piece",
            Unit::Pinch => "pinch",
        }
    }

    fn millilitres(self) -> Option<f64> {
        match self {
            Unit::Ml => Some(1.0),
            Unit::L => Some(1000.0),
            Unit::Tsp => Some(ML_PER_TSP),
            Unit::Tbsp => Some(ML_PER_TBSP),
            Unit::Cup => Some(ML_PER_CUP),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum ConversionError {
    #[error("quantity must be a positive, finite number")]
    InvalidQuantity,
    #[error("no density on record to convert {unit} of {ingredient} to grams")]
    MissingDensity { ingredient: String, unit: &'static str },
    #[error("no typical piece weight on record for {ingredient}")]
    MissingPieceWeight { ingredient: String },
}

/// Convert a quantity of `record` to grams.
pub fn to_grams(quantity: f64, unit: Unit, record: &IngredientRecord) -> Result<f64, ConversionError> {
    if !quantity.is_finite() || quantity <= 0.0 {
        return Err(ConversionError::InvalidQuantity);
    }
    match unit {
        Unit::G => Ok(quantity),
        Unit::Kg => Ok(quantity * 1000.0),
        Unit::Pinch => Ok(quantity * GRAMS_PER_PINCH),
        Unit::Piece => record
            .grams_per_piece
            .map(|g| g * quantity)
            .ok_or_else(|| ConversionError::MissingPieceWeight { ingredient: record.name.clone() }),
        volume => {
            let ml = volume.millilitres().expect("volume unit") * quantity;
            record
                .density_g_per_ml
                .map(|d| ml * d)
                .ok_or(ConversionError::MissingDensity { ingredient: record.name.clone(), unit: volume.label() })
        }
    }
}

/// Convert grams of `record` back into `unit` (used when swapping ingredients).
pub fn from_grams(grams: f64, unit: Unit, record: &IngredientRecord) -> Option<f64> {
    if !grams.is_finite() || grams <= 0.0 {
        return None;
    }
    match unit {
        Unit::G => Some(grams),
        Unit::Kg => Some(grams / 1000.0),
        Unit::Pinch => Some(grams / GRAMS_PER_PINCH),
        Unit::Piece => record.grams_per_piece.map(|g| grams / g),
        volume => record.density_g_per_ml.map(|d| grams / d / volume.millilitres().expect("volume unit")),
    }
}

/// Round a quantity to a kitchen-friendly precision for its unit.
pub fn round_quantity(quantity: f64, unit: Unit) -> f64 {
    let step = match unit {
        Unit::G | Unit::Ml => {
            if quantity >= 100.0 {
                5.0
            } else if quantity >= 10.0 {
                1.0
            } else {
                0.5
            }
        }
        Unit::Kg | Unit::L => 0.05,
        // Countable items: whole pieces once there are a few, else quarters (½ lemon).
        Unit::Piece if quantity >= 2.0 => 1.0,
        Unit::Tsp | Unit::Tbsp | Unit::Cup | Unit::Piece => 0.25,
        Unit::Pinch => 1.0,
    };
    let rounded = (quantity / step).round() * step;
    if rounded <= 0.0 { step } else { (rounded * 100.0).round() / 100.0 }
}
