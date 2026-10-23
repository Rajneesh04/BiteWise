//! Input constraints and recipe validation.

pub mod input;
pub mod safety;
pub mod targets;

pub use input::{validate_cadence, validate_client_recipe, validate_preferences, FieldError};
pub use safety::{check_recipe, ExclusionSet};
pub use targets::{assess_targets, check_recipe_targets, RequestAssessment};
