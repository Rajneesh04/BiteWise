//! Nutrition data and deterministic macro calculation. Independent of HTTP and AI.

pub mod calc;
pub mod dataset;
pub mod units;

pub use calc::{calculate, NutritionReport, NutritionStatus, QuantifiedIngredient};
pub use dataset::{Allergen, Category, DietClass, IngredientRecord, Macros, NutritionSource, StaticNutritionDb};
pub use units::Unit;
