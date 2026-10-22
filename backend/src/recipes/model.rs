//! Application schema shared by the API, business logic and generators.
//! Provider responses are normalized into these types; nothing here depends on
//! a particular LLM SDK.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::nutrition::{Macros, NutritionReport, Unit};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum HealthGoal {
    HighProtein,
    WeightManagement,
    #[default]
    Balanced,
    UseItUp,
}

impl HealthGoal {
    pub fn describe(self) -> &'static str {
        match self {
            HealthGoal::HighProtein => "build muscle / high protein",
            HealthGoal::WeightManagement => "weight management (satisfying, moderate-calorie meals)",
            HealthGoal::Balanced => "balanced everyday eating",
            HealthGoal::UseItUp => "use up ingredients before they expire",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum TargetPriority {
    Calories,
    Protein,
    #[default]
    Balance,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Cuisine {
    Indian,
    Asian,
    Mediterranean,
    #[default]
    Surprise,
}

impl Cuisine {
    pub fn label(self) -> &'static str {
        match self {
            Cuisine::Indian => "Indian",
            Cuisine::Asian => "Asian",
            Cuisine::Mediterranean => "Mediterranean",
            Cuisine::Surprise => "any cuisine (surprise me)",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum DietPreference {
    Vegetarian,
    Vegan,
    #[default]
    NoPreference,
}

impl DietPreference {
    pub fn as_class(self) -> crate::nutrition::DietClass {
        use crate::nutrition::DietClass;
        match self {
            DietPreference::Vegan => DietClass::Vegan,
            DietPreference::Vegetarian => DietClass::Vegetarian,
            DietPreference::NoPreference => DietClass::Omnivore,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct NutritionTargets {
    pub calories: f64,
    pub protein_g: f64,
    pub carbs_g: Option<f64>,
    pub fat_g: Option<f64>,
    pub priority: TargetPriority,
}

impl Default for NutritionTargets {
    fn default() -> Self {
        Self { calories: 550.0, protein_g: 30.0, carbs_g: None, fat_g: None, priority: TargetPriority::Balance }
    }
}

/// Everything the user tells us. Every field has a default so partial input works.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Preferences {
    pub ingredients: Vec<String>,
    pub include_pantry_staples: bool,
    pub goal: HealthGoal,
    pub targets: NutritionTargets,
    pub max_cook_minutes: u32,
    pub cuisine: Cuisine,
    pub diet: DietPreference,
    /// Strict exclusions with allergy semantics.
    pub allergies: Vec<String>,
    /// Excluded or disliked foods. Also strictly excluded.
    pub avoid: Vec<String>,
    pub servings: u32,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            ingredients: Vec::new(),
            include_pantry_staples: true,
            goal: HealthGoal::default(),
            targets: NutritionTargets::default(),
            max_cook_minutes: 20,
            cuisine: Cuisine::default(),
            diet: DietPreference::default(),
            allergies: Vec::new(),
            avoid: Vec::new(),
            servings: 2,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct RecipeIngredient {
    pub name: String,
    /// Quantity for the recipe's full `servings`.
    pub quantity: f64,
    pub unit: Unit,
    /// True for salt, oil, dry spices and similar staples.
    pub pantry_staple: bool,
    /// True when the user did not list it and it is not a pantry staple.
    pub needs_shopping: bool,
    /// Name of the nutrition record used, if matched.
    pub nutrition_match: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SubstitutionHint {
    pub ingredient: String,
    pub alternative: String,
    pub note: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum TargetStatus {
    OnTarget,
    NearTarget,
    OffTarget,
    /// The requested targets cannot be met together.
    Infeasible,
    /// Nutrition could not be verified, so the targets cannot be checked.
    Unverifiable,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct TargetCheck {
    pub status: TargetStatus,
    pub calories_delta_pct: Option<f64>,
    pub protein_delta_g: Option<f64>,
    pub explanations: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum AllergenStatus {
    /// No declared allergies or exclusions.
    NotApplicable,
    /// Every ingredient was matched and none conflicts with exclusions.
    NoConflictsFound,
    /// Some ingredients could not be checked against the exclusions.
    Uncertain,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SafetyReport {
    pub allergen_status: AllergenStatus,
    pub diet_verified: bool,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum GenerationMode {
    Live,
    Demo,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct GenerationSource {
    pub mode: GenerationMode,
    pub provider: String,
    pub model: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct Recipe {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub traditional_name: Option<String>,
    pub description: String,
    pub cuisine: String,
    pub servings: u32,
    pub prep_minutes: u32,
    pub cook_minutes: u32,
    pub ingredients: Vec<RecipeIngredient>,
    pub steps: Vec<String>,
    pub match_reasons: Vec<String>,
    pub substitutions: Vec<SubstitutionHint>,
    pub nutrition: NutritionReport,
    pub target_check: TargetCheck,
    pub safety: SafetyReport,
    pub source: GenerationSource,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct Menu {
    pub id: String,
    pub recipes: Vec<Recipe>,
    pub source: GenerationSource,
    /// Warnings about the request itself, e.g. infeasible targets.
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SubstituteOption {
    pub name: String,
    pub quantity: f64,
    pub unit: Unit,
    pub reason: String,
    /// Per-serving macros of the recipe after the swap, if verifiable.
    pub per_serving_after: Option<Macros>,
    pub calories_change_per_serving: Option<f64>,
    pub protein_change_per_serving: Option<f64>,
}
