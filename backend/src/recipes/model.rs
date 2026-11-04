//! Application schema shared by the API, business logic and generators.
//! Provider responses are normalized into these types; nothing here depends on
//! a particular LLM SDK.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::nutrition::{Category, Macros, NutritionReport, Unit};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum HealthGoal {
    HighProtein,
    WeightManagement,
    #[default]
    Balanced,
    UseItUp,
    /// The person set their own macro targets.
    Custom,
}

impl HealthGoal {
    pub fn describe(self) -> &'static str {
        match self {
            HealthGoal::HighProtein => "build muscle / high protein",
            HealthGoal::WeightManagement => "weight management (satisfying, moderate-calorie meals)",
            HealthGoal::Balanced => "balanced everyday eating",
            HealthGoal::UseItUp => "use up ingredients before they expire",
            HealthGoal::Custom => "custom macro targets set by the person",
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
    Continental,
    #[default]
    Surprise,
}

impl Cuisine {
    pub fn label(self) -> &'static str {
        match self {
            Cuisine::Indian => "Indian",
            Cuisine::Asian => "Asian",
            Cuisine::Mediterranean => "Mediterranean",
            Cuisine::Continental => "Continental",
            Cuisine::Surprise => "any cuisine (surprise me)",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum DietPreference {
    /// Lacto-vegetarian: no meat, fish or eggs.
    Vegetarian,
    /// Lacto-vegetarian with protein-forward dishes.
    HighProteinVeg,
    /// Vegetarian plus eggs.
    Eggetarian,
    Vegan,
    /// Non-vegetarian: everything allowed.
    #[default]
    NoPreference,
}

impl DietPreference {
    pub fn as_class(self) -> crate::nutrition::DietClass {
        use crate::nutrition::DietClass;
        match self {
            DietPreference::Vegan => DietClass::Vegan,
            DietPreference::Vegetarian | DietPreference::HighProteinVeg | DietPreference::Eggetarian => DietClass::Vegetarian,
            DietPreference::NoPreference => DietClass::Omnivore,
        }
    }

    /// Vegetarian in the Indian sense excludes eggs; eggetarian allows them.
    pub fn excludes_eggs(self) -> bool {
        matches!(self, DietPreference::Vegetarian | DietPreference::HighProteinVeg | DietPreference::Vegan)
    }

    /// Short plain-language name ("vegetarian", "non-vegetarian").
    pub fn label(self) -> &'static str {
        match self {
            DietPreference::Vegetarian => "vegetarian",
            DietPreference::HighProteinVeg => "high-protein vegetarian",
            DietPreference::Eggetarian => "eggetarian",
            DietPreference::Vegan => "vegan",
            DietPreference::NoPreference => "non-vegetarian",
        }
    }

    pub fn describe(self) -> &'static str {
        match self {
            DietPreference::Vegetarian => "vegetarian (no meat, fish or eggs; dairy is fine)",
            DietPreference::HighProteinVeg => {
                "high-protein vegetarian (no meat, fish or eggs; lean on paneer, tofu, soy, lentils, beans, greek yogurt)"
            }
            DietPreference::Eggetarian => "eggetarian (vegetarian plus eggs; no meat or fish)",
            DietPreference::Vegan => "vegan (no meat, fish, eggs, dairy or honey)",
            DietPreference::NoPreference => "non-vegetarian (meat, fish, eggs and dairy all allowed)",
        }
    }
}

/// A meal in the daily schedule.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum MealSlot {
    #[serde(alias = "Breakfast")]
    Breakfast,
    #[serde(alias = "Lunch")]
    Lunch,
    /// Evening or pre-workout snack.
    #[serde(alias = "Snack")]
    Snack,
    #[serde(alias = "Dinner")]
    Dinner,
}

impl MealSlot {
    pub const ALL: [MealSlot; 4] = [MealSlot::Breakfast, MealSlot::Lunch, MealSlot::Snack, MealSlot::Dinner];

    pub fn label(self) -> &'static str {
        match self {
            MealSlot::Breakfast => "Breakfast",
            MealSlot::Lunch => "Lunch",
            MealSlot::Snack => "Snack",
            MealSlot::Dinner => "Dinner",
        }
    }

    /// Relative share of daily energy before normalizing across the chosen slots.
    pub fn weight(self) -> f64 {
        match self {
            MealSlot::Breakfast => 25.0,
            MealSlot::Lunch => 35.0,
            MealSlot::Snack => 15.0,
            MealSlot::Dinner => 30.0,
        }
    }

    /// Guidance for the recipe writer about what suits this slot.
    pub fn guidance(self) -> &'static str {
        match self {
            MealSlot::Breakfast => "a breakfast dish: quick morning food such as eggs, oats, chillas, toast, yogurt bowls or smoothies",
            MealSlot::Lunch => "a full, satisfying lunch that packs or reheats well",
            MealSlot::Snack => "a light evening or pre-workout snack: quick (ideally 10 minutes or less), easy to digest, can be no-cook",
            MealSlot::Dinner => "a complete, comforting dinner",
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
    /// Several cuisine styles to mix. Takes precedence over `cuisine` when non-empty.
    pub cuisines: Vec<Cuisine>,
    pub diet: DietPreference,
    /// Strict exclusions with allergy semantics.
    pub allergies: Vec<String>,
    /// Excluded or disliked foods. Also strictly excluded.
    pub avoid: Vec<String>,
    pub servings: u32,
}

impl Preferences {
    /// The cuisines to draw from; empty means any.
    pub fn effective_cuisines(&self) -> Vec<Cuisine> {
        let mut out: Vec<Cuisine> = if self.cuisines.is_empty() { vec![self.cuisine] } else { self.cuisines.clone() };
        out.retain(|c| *c != Cuisine::Surprise);
        out.sort_by_key(|c| *c as u8);
        out.dedup();
        out
    }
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
            cuisines: Vec::new(),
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
    /// Dataset category of the matched record (used for grocery grouping).
    #[serde(default)]
    pub category: Option<Category>,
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
    /// Prompt version used for live generation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_version: Option<String>,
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

/// How a slot's share of the daily targets was derived.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SlotShare {
    pub slot: MealSlot,
    /// Fraction of the daily targets assigned to this slot (shares sum to 1).
    pub share: f64,
    /// Per-serving targets for this slot.
    pub targets: NutritionTargets,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PlannedMeal {
    pub slot: MealSlot,
    pub share: f64,
    /// Per-serving targets this meal was generated and checked against.
    pub targets: NutritionTargets,
    pub recipe: Recipe,
    /// True when this recipe repeats an earlier day because too few distinct recipes fit.
    pub repeat: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct DayPlan {
    pub index: usize,
    pub name: String,
    pub meals: Vec<PlannedMeal>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct WeekPlan {
    pub id: String,
    pub days: Vec<DayPlan>,
    pub meal_slots: Vec<MealSlot>,
    pub slot_shares: Vec<SlotShare>,
    /// Daily per-person targets as requested.
    pub daily_targets: NutritionTargets,
    pub source: GenerationSource,
    pub warnings: Vec<String>,
}

pub const DAY_NAMES: [&str; 7] = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
