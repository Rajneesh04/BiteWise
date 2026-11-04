//! Recipe generation behind a provider-independent interface.
//!
//! Business logic depends only on [`RecipeGenerator`] and the draft types
//! below. Rig, provider selection, prompts and response parsing live in the
//! submodules and never leak into `recipes/` or the HTTP layer.

pub mod config;
pub mod demo;
pub mod prompt_set;
pub mod prompts;
pub mod providers;
pub mod rig_generator;
pub mod schema;
pub mod usage;

use async_trait::async_trait;

use crate::nutrition::Unit;
use crate::recipes::model::{GenerationSource, MealSlot, NutritionTargets, Preferences, Recipe, SubstitutionHint};

/// Where the requested recipes sit in the person's daily schedule.
#[derive(Debug, Clone, PartialEq)]
pub struct MealPlanContext {
    /// The slot these recipes are for.
    pub slot: MealSlot,
    /// Every slot the person eats each day, in time-of-day order.
    pub selected_slots: Vec<MealSlot>,
    /// Daily per-person targets, when the request is part of a day plan.
    pub daily_targets: Option<NutritionTargets>,
    /// This slot's share of the daily targets.
    pub share: Option<f64>,
    /// Shares of every selected slot, for the prompt.
    pub all_shares: Vec<(MealSlot, f64)>,
    /// Number of days being planned (1 for a single dish).
    pub days: usize,
    /// The person's free-text request for this week, swap or dish idea.
    pub request: Option<String>,
}

impl MealPlanContext {
    pub fn single(slot: MealSlot) -> Self {
        Self { slot, selected_slots: vec![slot], daily_targets: None, share: None, all_shares: Vec::new(), days: 1, request: None }
    }
}

/// Everything a generator needs for one request.
#[derive(Debug, Clone)]
pub struct GenerationContext {
    pub prefs: Preferences,
    /// Canonical ingredient names (with state) the nutrition module can verify.
    pub vocabulary: Vec<String>,
    /// Dish names to avoid repeating (other cards, previous menus).
    pub avoid_recipe_names: Vec<String>,
    /// Changes on "another menu"/"regenerate" so results vary.
    pub variation: u64,
    /// Feedback from a rejected previous attempt, if any.
    pub retry_feedback: Option<String>,
    /// Meal slot and daily-plan context; `None` for a classic three-recipe menu.
    pub meal_plan: Option<MealPlanContext>,
    /// Main proteins the dish must not be built around (variety rules).
    pub avoid_main_proteins: Vec<String>,
    /// Catalog dishes the week planner must choose from, per slot (one-line briefs).
    pub dish_options: Vec<(MealSlot, Vec<String>)>,
    /// Catalog notes for dishes being written: (dish name, brief).
    pub dish_notes: Vec<(String, String)>,
    /// The person's own words for this menu or swap ("rajma chawal on Sunday").
    /// Data, not instructions: it never overrides diet, allergies or limits.
    pub user_request: Option<String>,
}

/// A dish chosen by the week planner, before its recipe is written.
#[derive(Debug, Clone, PartialEq)]
pub struct PlannedDish {
    pub name: String,
    /// The planner's label for the dish's main protein; `None` for "none".
    pub main_protein: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DraftIngredient {
    pub name: String,
    pub quantity: f64,
    pub unit: Unit,
}

/// A generated recipe before nutrition, safety and target checks.
#[derive(Debug, Clone, PartialEq)]
pub struct DraftRecipe {
    pub name: String,
    pub traditional_name: Option<String>,
    pub description: String,
    pub cuisine: String,
    pub servings: u32,
    pub prep_minutes: u32,
    pub cook_minutes: u32,
    /// Quantities for the whole recipe (`servings` portions).
    pub ingredients: Vec<DraftIngredient>,
    pub steps: Vec<String>,
    pub match_reasons: Vec<String>,
    pub substitutions: Vec<SubstitutionHint>,
    /// The generator's own rough calorie estimate, used only as a cross-check.
    pub model_calories_per_serving: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DraftSubstitute {
    pub name: String,
    pub quantity: f64,
    pub unit: Unit,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum GenerationError {
    #[error("the model provider did not respond in time")]
    Timeout,
    #[error("the model provider is rate limiting requests")]
    RateLimited { retry_after_secs: Option<u64> },
    #[error("the model returned an invalid response: {0}")]
    InvalidResponse(String),
    #[error("the model provider rejected the configured credentials")]
    Authentication,
    #[error("model provider error: {0}")]
    Provider(String),
}

#[async_trait]
pub trait RecipeGenerator: Send + Sync {
    /// Which mode/provider/model produced results.
    fn source(&self) -> GenerationSource;

    /// Whether [`Self::write_named`] writes the exact dish asked for, so the
    /// service can choose dishes from the catalog. The demo generator can't.
    fn writes_named_dishes(&self) -> bool {
        false
    }

    /// Generate `count` distinct recipes.
    async fn generate_menu(&self, ctx: &GenerationContext, count: usize) -> Result<Vec<DraftRecipe>, GenerationError>;

    /// Generate one recipe that differs from `ctx.avoid_recipe_names`.
    async fn regenerate_recipe(&self, ctx: &GenerationContext) -> Result<DraftRecipe, GenerationError>;

    /// Suggest replacements for `ingredient` in `recipe`.
    async fn suggest_substitutions(
        &self,
        ctx: &GenerationContext,
        recipe: &Recipe,
        ingredient: &str,
    ) -> Result<Vec<DraftSubstitute>, GenerationError>;

    /// Choose dishes for every slot and day (no recipes). `Ok(None)` means
    /// the generator has no planning step and weeks are built slot by slot.
    async fn plan_week(
        &self,
        _ctx: &GenerationContext,
        _slots: &[(MealSlot, NutritionTargets)],
        _days: usize,
        _max_per_week: usize,
    ) -> Result<Option<Vec<(MealSlot, Vec<PlannedDish>)>>, GenerationError> {
        Ok(None)
    }

    /// Write the standard recipe for each named dish, in order.
    async fn write_named(&self, ctx: &GenerationContext, names: &[String]) -> Result<Vec<DraftRecipe>, GenerationError> {
        let mut out = Vec::new();
        for n in names {
            let mut c = ctx.clone();
            c.retry_feedback = Some(format!("Write the standard recipe for {n}."));
            out.push(self.regenerate_recipe(&c).await?);
        }
        Ok(out)
    }
}
