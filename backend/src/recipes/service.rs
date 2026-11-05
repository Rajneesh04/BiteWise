//! Recipe business logic: validation, safety filtering, nutrition, targets.
//! Depends on [`RecipeGenerator`] and [`NutritionSource`] only.

use std::sync::Arc;

use crate::ai::{DraftIngredient, DraftRecipe, GenerationContext, GenerationError, MealPlanContext, PlannedDish, RecipeGenerator};
use crate::nutrition::calc::compare_with_model_estimate;
use crate::nutrition::{calculate, Macros, NutritionSource, QuantifiedIngredient};
use crate::recipes::catalog::{request_score, CandidateQuery as DishQuery, Catalog, Dish, RequestTerms};
use crate::recipes::model::{
    DayPlan, MealSlot, Menu, NutritionTargets, PlannedMeal, Preferences, Recipe, RecipeIngredient, SubstituteOption, TargetCheck, WeekPlan, DAY_NAMES,
};
use crate::recipes::plan::{remaining_targets, slot_share_table, slot_shares, slot_targets};
use crate::recipes::scaling::scale_quantities;
use crate::recipes::substitutes::{dataset_candidates, CandidateQuery};
use crate::recipes::variety::{self, Labeled, VarietyRules};
use crate::validation::input::validate_cadence;
use crate::validation::safety::{check_ingredient, check_recipe, ExclusionSet, IngredientSafety};
use crate::validation::{
    assess_targets, check_recipe_targets, clean_request, validate_client_recipe, validate_preferences, FieldError, RequestAssessment,
};

pub const MENU_SIZE: usize = 3;
/// Extra minutes over the requested limit before a recipe is rejected.
pub const TIME_SLACK_MINUTES: u32 = 10;

#[derive(Debug, thiserror::Error)]
pub enum ServiceError {
    #[error("invalid input")]
    Invalid(Vec<FieldError>),
    #[error(transparent)]
    Generation(#[from] GenerationError),
    #[error("{0}")]
    Unsafe(String),
    #[error("{0}")]
    NoAcceptableRecipe(String),
    #[error("{0}")]
    NotFound(String),
}

impl From<Vec<FieldError>> for ServiceError {
    fn from(e: Vec<FieldError>) -> Self {
        ServiceError::Invalid(e)
    }
}

/// A request for a full multi-day plan.
#[derive(Debug, Clone)]
pub struct WeekRequest {
    /// Ingredients, diet, cuisines, exclusions, servings and time. `targets` is ignored.
    pub preferences: Preferences,
    /// Per-person daily targets, divided across `meal_slots`.
    pub daily_targets: NutritionTargets,
    pub meal_slots: Vec<MealSlot>,
    pub days: usize,
    pub variation: u64,
    pub avoid_recipe_names: Vec<String>,
    /// Free-text wish for the week ("rajma chawal on Sunday, no fried snacks").
    pub request: Option<String>,
}

/// Replace one meal in a day while keeping the day near its targets.
#[derive(Debug, Clone)]
pub struct WeekSwapRequest {
    pub preferences: Preferences,
    pub daily_targets: NutritionTargets,
    pub meal_slots: Vec<MealSlot>,
    pub slot: MealSlot,
    /// Per-serving macros of the day's other meals.
    pub other_meals: Vec<Macros>,
    /// Every dish name in the current plan, so the replacement is new.
    pub avoid_recipe_names: Vec<String>,
    pub variation: u64,
    /// The day's other recipes (optional). Their main proteins are worked out
    /// server-side so the replacement keeps the day varied.
    pub other_recipes: Vec<Recipe>,
    /// What the person wants instead ("something with paneer", "Masala Dosa").
    pub request: Option<String>,
}

pub struct MenuService {
    generator: Arc<dyn RecipeGenerator>,
    db: Arc<dyn NutritionSource>,
    max_extra_attempts: usize,
    /// Curated dishes to plan from (used when the generator writes named dishes).
    catalog: Option<Arc<Catalog>>,
    /// Enforce main-protein variety on weekly plans.
    variety: bool,
}

/// How a week was produced; used by the eval runner and logs.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct WeekStats {
    /// `planned`, `batches` (no planner) or `batches_after_plan_error`.
    pub path: String,
    pub planner_attempts: u32,
    /// Variety feedback sent back to the planner, one per retry.
    pub planner_feedback: Vec<String>,
    /// Cells breaking variety rules in the plan that was used (by the planner's labels).
    pub plan_variety_cells: usize,
    /// Written dishes rejected by safety, diet or time checks.
    pub dishes_rejected: usize,
    /// Rejected dishes successfully replaced.
    pub dishes_replaced: usize,
    /// Cells breaking variety rules after writing (by recipe ingredients), before fixing.
    pub variety_cells_before: usize,
    pub variety_replaced: usize,
    /// Cells still breaking variety rules in the final plan.
    pub variety_cells_after: usize,
    /// Dishes were chosen from the catalog.
    #[serde(default)]
    pub catalog: bool,
    /// Planner choices that weren't catalog options for their slot (replaced).
    #[serde(default)]
    pub off_catalog: usize,
}

/// Progress of a week being generated, for streaming to the client.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(tag = "stage", rename_all = "snake_case")]
pub enum WeekProgress {
    /// Choosing dish names (attempt 1, 2, ...).
    Planning { attempt: u32 },
    /// Writing recipes: `done` of `total` dishes.
    Writing { done: usize, total: usize },
    /// Checking main-protein variety across the week.
    Checking,
    /// Replacing rejected or repetitive dishes.
    Fixing { done: usize, total: usize },
}

/// Receives [`WeekProgress`] events. Must not block.
pub type ProgressFn<'a> = &'a (dyn Fn(WeekProgress) + Send + Sync);

/// A slot needs at least this many catalog dishes to plan from the catalog.
pub const CATALOG_MIN_OPTIONS: usize = 3;
/// Most catalog options shown to the planner per slot.
pub const CATALOG_SHORTLIST: usize = 30;

/// Planner calls per week when its plan breaks variety rules.
pub const PLAN_ATTEMPTS: u32 = 3;
/// Rounds of post-write replacement for dishes breaking variety rules.
pub const VARIETY_ROUNDS: usize = 2;

struct Checked {
    prefs: Preferences,
    assessment: RequestAssessment,
    exclusions: ExclusionSet,
    /// The person's request, normalized. A dish they named keeps their diet and
    /// allergy rules but may exceed the time limit.
    request_text: Option<String>,
}

impl Checked {
    fn with_request(mut self, plan: Option<&MealPlanContext>) -> Self {
        self.request_text = plan.and_then(|p| p.request.as_deref()).map(crate::recipes::catalog::key);
        self
    }

    fn named_in_request(&self, dish: &str) -> bool {
        let k = crate::recipes::catalog::key(dish);
        k.len() >= 4 && self.request_text.as_ref().is_some_and(|t| format!(" {t} ").contains(&format!(" {k} ")))
    }
}

impl MenuService {
    pub fn new(generator: Arc<dyn RecipeGenerator>, db: Arc<dyn NutritionSource>) -> Self {
        Self { generator, db, max_extra_attempts: 3, variety: true, catalog: None }
    }

    /// Plan from the curated dish catalog instead of free generation.
    pub fn with_catalog(mut self, catalog: Arc<Catalog>) -> Self {
        self.catalog = Some(catalog);
        self
    }

    /// The catalog, when it can be used: the generator must write the exact dishes asked for.
    fn catalog(&self) -> Option<&Catalog> {
        self.catalog.as_deref().filter(|c| !c.is_empty() && self.generator.writes_named_dishes())
    }

    /// Catalog dishes for one slot, best first.
    #[allow(clippy::too_many_arguments)]
    fn slot_options<'c>(
        &self,
        cat: &'c Catalog,
        c: &Checked,
        slot: MealSlot,
        avoid_names: &[String],
        avoid_proteins: &[String],
        variation: u64,
        min_count: usize,
        request: Option<&RequestTerms>,
    ) -> Vec<&'c Dish> {
        let q = DishQuery {
            slot,
            prefs: &c.prefs,
            exclusions: &c.exclusions,
            max_minutes: c.prefs.max_cook_minutes + TIME_SLACK_MINUTES,
            avoid_names,
            avoid_proteins,
            variation,
            min_count,
            request,
        };
        cat.candidates(&q, self.db.as_ref())
    }

    /// Catalog dishes the request names that suit this slot and the person's diet, allergies and time.
    /// With `any_slot` (a swap or dish idea the person typed), a named dish is
    /// used even if it's usually eaten at another meal.
    fn named_dishes<'c>(&self, cat: &'c Catalog, c: &Checked, slot: MealSlot, request: Option<&str>, any_slot: bool) -> Vec<&'c Dish> {
        let Some(text) = request else { return Vec::new() };
        // Asked for by name: diet and allergies still apply, the time limit doesn't.
        let q = |slot: MealSlot| DishQuery {
            slot,
            prefs: &c.prefs,
            exclusions: &c.exclusions,
            max_minutes: u32::MAX,
            avoid_names: &[],
            avoid_proteins: &[],
            variation: 0,
            min_count: 0,
            request: None,
        };
        cat.mentioned(text)
            .into_iter()
            .filter(|d| {
                let at = if any_slot && !d.slots.contains(&slot) { d.slots[0] } else { slot };
                cat.suits(d, &q(at), self.db.as_ref())
            })
            .collect()
    }

    /// Variety key for a written recipe: the catalog's main protein when the
    /// dish is a catalog dish, otherwise computed from ingredient weights.
    fn protein_of(&self, recipe: &Recipe) -> Option<String> {
        match self.catalog().and_then(|c| c.find(&recipe.name)) {
            Some(d) => d.main_protein.clone(),
            None => variety::dominant_protein(recipe, self.db.as_ref()),
        }
    }

    /// Turn main-protein variety enforcement on or off (on by default).
    pub fn with_variety(mut self, on: bool) -> Self {
        self.variety = on;
        self
    }

    pub fn generator(&self) -> &dyn RecipeGenerator {
        self.generator.as_ref()
    }

    pub fn dataset_size(&self) -> usize {
        self.db.records().len()
    }

    fn check(&self, prefs: &Preferences) -> Result<Checked, ServiceError> {
        let mut prefs = validate_preferences(prefs)?;
        // Vegetarian (lacto) and vegan diets exclude eggs, which the dataset
        // classes as vegetarian. Enforce it as an exclusion so every check,
        // prompt and demo template sees it.
        let mentions_egg = |t: &String| t.split_whitespace().any(|w| w.eq_ignore_ascii_case("egg") || w.eq_ignore_ascii_case("eggs"));
        if prefs.diet.excludes_eggs() && !prefs.avoid.iter().any(mentions_egg) {
            prefs.avoid.push("eggs".into());
        }
        let assessment = assess_targets(&prefs.targets);
        let exclusions = ExclusionSet::new(&prefs.allergies, &prefs.avoid);
        Ok(Checked { prefs, assessment, exclusions, request_text: None })
    }

    fn context(&self, prefs: &Preferences, avoid: Vec<String>, variation: u64, meal_plan: Option<MealPlanContext>) -> GenerationContext {
        let vocabulary = self
            .db
            .records()
            .iter()
            .filter(|r| r.name != "water")
            .map(|r| match &r.state {
                Some(s) if !s.is_empty() => format!("{} ({s})", r.name),
                _ => r.name.clone(),
            })
            .collect();
        GenerationContext {
            prefs: prefs.clone(),
            vocabulary,
            avoid_recipe_names: avoid,
            variation,
            retry_feedback: None,
            avoid_main_proteins: Vec::new(),
            dish_options: Vec::new(),
            dish_notes: Vec::new(),
            user_request: meal_plan.as_ref().and_then(|p| p.request.clone()),
            meal_plan,
        }
    }

    pub async fn generate_menu(&self, prefs: &Preferences, avoid: Vec<String>, variation: u64, count: usize) -> Result<Menu, ServiceError> {
        self.menu_inner(prefs, avoid, variation, count, None).await
    }

    /// Recipes for one meal slot (single-dish mode), optionally steered by a free-text request.
    pub async fn generate_menu_for_slot(
        &self,
        prefs: &Preferences,
        slot: Option<MealSlot>,
        avoid: Vec<String>,
        variation: u64,
        count: usize,
        request: Option<String>,
    ) -> Result<Menu, ServiceError> {
        let request = clean_request(request.as_deref()).map_err(ServiceError::Invalid)?;
        let plan = slot.map(|s| MealPlanContext { request, ..MealPlanContext::single(s) });
        self.menu_inner(prefs, avoid, variation, count, plan).await
    }

    async fn menu_inner(
        &self,
        prefs: &Preferences,
        avoid: Vec<String>,
        variation: u64,
        count: usize,
        plan: Option<MealPlanContext>,
    ) -> Result<Menu, ServiceError> {
        let count = count.clamp(1, 7);
        let c = self.check(prefs)?.with_request(plan.as_ref());
        let mut recipes: Vec<Recipe> = Vec::new();
        let mut rejections = Vec::new();
        let mut from_catalog = false;
        if let (Some(cat), Some(p)) = (self.catalog(), plan.as_ref()) {
            // Dishes the request names first, then options matching its words, then the
            // best options with distinct main proteins. A request for something the
            // catalog doesn't have goes to free generation.
            let terms = p.request.as_deref().map(RequestTerms::parse);
            let options = self.slot_options(cat, &c, p.slot, &avoid, &[], variation, count, terms.as_ref());
            let named = self.named_dishes(cat, &c, p.slot, p.request.as_deref(), true);
            let wants = terms.as_ref().filter(|t| !t.want.is_empty());
            let matching: Vec<&Dish> = match wants {
                Some(t) => options.iter().copied().filter(|d| request_score(d, t) == t.want.len()).collect(),
                None => options.clone(),
            };
            let off_catalog = wants.is_some() && named.is_empty() && matching.is_empty();
            let mut picked: Vec<&Dish> = Vec::new();
            for d in named.iter().chain(matching.iter()).copied().take(count * 4) {
                if picked.len() == count {
                    break;
                }
                if picked.iter().any(|x| x.id == d.id) {
                    continue;
                }
                if d.main_protein.is_none() || !picked.iter().any(|x| x.main_protein == d.main_protein) {
                    picked.push(d);
                }
            }
            if off_catalog {
                picked.clear();
            }
            if !picked.is_empty() {
                from_catalog = true;
                let names: Vec<String> = picked.iter().map(|d| d.name.clone()).collect();
                let job = SlotJob { slot: p.slot, share: p.share.unwrap_or(1.0), prefs: prefs.clone(), plan: p.clone() };
                match self.write_chunk(&job, &names, variation).await {
                    Ok(written) => {
                        for r in written {
                            match r {
                                Ok(r) => recipes.push(r),
                                Err(reason) => rejections.push(reason),
                            }
                        }
                    }
                    Err(ServiceError::Generation(
                        e @ (GenerationError::Authentication | GenerationError::RateLimited { .. } | GenerationError::Timeout),
                    )) => return Err(e.into()),
                    Err(e) => tracing::warn!(error = %e, "catalog menu failed"),
                }
            }
        }
        let mut ctx = self.context(&c.prefs, avoid, variation, plan);
        if !from_catalog {
            let drafts = self.generator.generate_menu(&ctx, count).await?;
            for d in drafts {
                self.accept(d, &c, &mut recipes, &mut rejections);
            }
        }
        let mut attempts = 0;
        while recipes.len() < count && attempts < self.max_extra_attempts {
            attempts += 1;
            ctx.avoid_recipe_names.extend(recipes.iter().map(|r| r.name.clone()));
            ctx.avoid_recipe_names.dedup();
            ctx.retry_feedback = rejections.last().cloned();
            ctx.variation = ctx.variation.wrapping_add(attempts as u64 * 7919);
            match self.generator.regenerate_recipe(&ctx).await {
                Ok(d) => self.accept(d, &c, &mut recipes, &mut rejections),
                Err(GenerationError::InvalidResponse(e)) => rejections.push(e),
                Err(e) if recipes.is_empty() => return Err(e.into()),
                Err(e) => {
                    tracing::warn!(error = %e, "could not fill menu");
                    break;
                }
            }
        }
        if recipes.is_empty() {
            return Err(ServiceError::NoAcceptableRecipe(format!(
                "No recipe passed the safety and preference checks. {}",
                rejections.first().cloned().unwrap_or_default()
            )));
        }
        let mut warnings = c.assessment.warnings.clone();
        if recipes.len() < count {
            warnings.push(format!(
                "Only {} recipe{} passed the allergy, diet and time checks for these preferences.",
                recipes.len(),
                if recipes.len() == 1 { "" } else { "s" }
            ));
        }
        Ok(Menu { id: uuid::Uuid::new_v4().to_string(), recipes, source: self.generator.source(), warnings })
    }

    fn accept(&self, d: DraftRecipe, c: &Checked, recipes: &mut Vec<Recipe>, rejections: &mut Vec<String>) {
        if recipes.iter().any(|r| r.name.eq_ignore_ascii_case(&d.name)) {
            rejections.push(format!("duplicate recipe {}", d.name));
            return;
        }
        match self.finalize(d, c) {
            Ok(r) => recipes.push(r),
            Err(reason) => {
                tracing::info!(%reason, "rejected generated recipe");
                rejections.push(reason);
            }
        }
    }

    pub async fn regenerate_recipe(&self, prefs: &Preferences, avoid: Vec<String>, variation: u64) -> Result<Recipe, ServiceError> {
        self.regen_inner(prefs, avoid, variation, None, Vec::new()).await
    }

    pub async fn regenerate_recipe_for_slot(
        &self,
        prefs: &Preferences,
        slot: Option<MealSlot>,
        avoid: Vec<String>,
        variation: u64,
        request: Option<String>,
    ) -> Result<Recipe, ServiceError> {
        let request = clean_request(request.as_deref()).map_err(ServiceError::Invalid)?;
        let plan = slot.map(|s| MealPlanContext { request, ..MealPlanContext::single(s) });
        self.regen_inner(prefs, avoid, variation, plan, Vec::new()).await
    }

    async fn regen_inner(
        &self,
        prefs: &Preferences,
        avoid: Vec<String>,
        variation: u64,
        plan: Option<MealPlanContext>,
        avoid_proteins: Vec<String>,
    ) -> Result<Recipe, ServiceError> {
        let c = self.check(prefs)?.with_request(plan.as_ref());
        if let (Some(cat), Some(p)) = (self.catalog(), plan.as_ref()) {
            // A dish the request names wins; otherwise rotate through the best few options
            // (those matching the request's words, when it has any). A request for
            // something the catalog doesn't have goes to free generation below.
            let terms = p.request.as_deref().map(RequestTerms::parse);
            let named = self.named_dishes(cat, &c, p.slot, p.request.as_deref(), true);
            let options = self.slot_options(cat, &c, p.slot, &avoid, &avoid_proteins, variation, 1, terms.as_ref());
            // Every wanted word must match; otherwise the person asked for something the
            // catalog doesn't have, and free generation writes it.
            let options: Vec<&Dish> = match terms.as_ref().filter(|t| !t.want.is_empty()) {
                _ if !named.is_empty() => named,
                Some(t) => options.into_iter().filter(|d| request_score(d, t) == t.want.len()).collect(),
                None => options,
            };
            let take = if p.request.is_some() { options.len().min(3) } else { options.len().min(6) };
            let job = SlotJob { slot: p.slot, share: p.share.unwrap_or(1.0), prefs: prefs.clone(), plan: p.clone() };
            let start = if p.request.is_some() { 0 } else { variation as usize };
            for k in 0..take.min(3) {
                let dish = options[(start + k) % take];
                match self.write_chunk(&job, std::slice::from_ref(&dish.name), variation.wrapping_add(k as u64)).await {
                    Ok(mut written) => match written.pop() {
                        Some(Ok(r)) => return Ok(r),
                        Some(Err(reason)) => tracing::info!(%reason, dish = %dish.name, "catalog dish rejected"),
                        None => {}
                    },
                    Err(ServiceError::Generation(
                        e @ (GenerationError::Authentication | GenerationError::RateLimited { .. } | GenerationError::Timeout),
                    )) => return Err(e.into()),
                    Err(e) => tracing::warn!(error = %e, dish = %dish.name, "catalog dish failed"),
                }
            }
        }
        let mut ctx = self.context(&c.prefs, avoid, variation, plan);
        ctx.avoid_main_proteins = avoid_proteins;
        let mut last = String::new();
        for attempt in 0..=self.max_extra_attempts {
            ctx.variation = variation.wrapping_add(attempt as u64 * 104729);
            let draft = self.generator.regenerate_recipe(&ctx).await?;
            if ctx.avoid_recipe_names.iter().any(|n| n.eq_ignore_ascii_case(&draft.name)) {
                last = format!("{} repeats an existing recipe", draft.name);
            } else {
                match self.finalize(draft, &c) {
                    Ok(r) => return Ok(r),
                    Err(reason) => last = reason,
                }
            }
            ctx.retry_feedback = Some(last.clone());
        }
        Err(ServiceError::NoAcceptableRecipe(format!("Could not find another recipe that fits: {last}")))
    }

    /// Validate a draft and turn it into a checked recipe, or explain the rejection.
    fn finalize(&self, mut d: DraftRecipe, c: &Checked) -> Result<Recipe, String> {
        let p = &c.prefs;
        if let Some(problem) = unsafe_output(&d) {
            return Err(format!("{} was rejected: {problem}", d.name));
        }
        let total_time = d.prep_minutes + d.cook_minutes;
        if total_time > p.max_cook_minutes + TIME_SLACK_MINUTES && !c.named_in_request(&d.name) {
            return Err(format!("{} takes {total_time} minutes, over the {} minute limit", d.name, p.max_cook_minutes));
        }
        // Normalize to the requested serving count.
        if d.servings != p.servings {
            let lines = to_lines(&d.ingredients);
            let scaled = scale_quantities(&lines, d.servings, p.servings);
            d.ingredients = scaled.into_iter().map(|l| DraftIngredient { name: l.name, quantity: l.quantity, unit: l.unit }).collect();
            d.servings = p.servings;
        }
        let safety = check_recipe(d.ingredients.iter().map(|i| i.name.as_str()), self.db.as_ref(), &c.exclusions, p.diet.as_class());
        if let Some(v) = safety.violations.first() {
            return Err(format!("{} was rejected: {} (excluded: {})", d.name, v.reason, v.term));
        }
        if let Some(name) = safety.diet_violations.first() {
            return Err(format!("{} was rejected: {name} does not fit a {} diet", d.name, p.diet.label()));
        }
        // Substitution hints must not reintroduce excluded ingredients.
        d.substitutions.retain(|h| self.substitute_allowed(&h.alternative, c));

        let lines = to_lines(&d.ingredients);
        let mut nutrition = calculate(&lines, d.servings, self.db.as_ref());
        if let Some(note) = d.model_calories_per_serving.and_then(|m| compare_with_model_estimate(&nutrition.per_serving, m)) {
            nutrition.notes.push(note);
        }
        let mut target_check = check_recipe_targets(&nutrition, &p.targets, &c.assessment);
        if total_time > p.max_cook_minutes {
            target_check.explanations.push(format!("Takes about {total_time} minutes, a little over your {}-minute limit.", p.max_cook_minutes));
        }

        Ok(Recipe {
            id: uuid::Uuid::new_v4().to_string(),
            ingredients: self.annotate(&d.ingredients, p),
            name: d.name,
            traditional_name: d.traditional_name,
            description: d.description,
            cuisine: d.cuisine,
            servings: d.servings,
            prep_minutes: d.prep_minutes,
            cook_minutes: d.cook_minutes,
            steps: d.steps,
            match_reasons: d.match_reasons,
            substitutions: d.substitutions,
            nutrition,
            target_check,
            safety: safety.report,
            source: self.generator.source(),
        })
    }

    fn substitute_allowed(&self, name: &str, c: &Checked) -> bool {
        match check_ingredient(name, self.db.as_ref(), &c.exclusions) {
            IngredientSafety::Violates(_) => false,
            // With declared allergies, an unverifiable substitute is not offered.
            IngredientSafety::Unknown => !c.exclusions.has_allergies() && c.prefs.diet == crate::recipes::model::DietPreference::NoPreference,
            IngredientSafety::NoConflict => self.db.lookup(name).is_some_and(|r| r.allows_diet(c.prefs.diet.as_class())),
        }
    }

    fn annotate(&self, ingredients: &[DraftIngredient], p: &Preferences) -> Vec<RecipeIngredient> {
        ingredients
            .iter()
            .map(|i| {
                let record = self.db.lookup(&i.name);
                let staple = record.is_some_and(|r| r.is_pantry_staple());
                let user_has = p
                    .ingredients
                    .iter()
                    .any(|u| u.eq_ignore_ascii_case(&i.name) || matches!((self.db.lookup(u), record), (Some(a), Some(b)) if a.name == b.name));
                RecipeIngredient {
                    name: i.name.clone(),
                    quantity: i.quantity,
                    unit: i.unit,
                    pantry_staple: staple,
                    needs_shopping: !user_has && !(staple && p.include_pantry_staples),
                    nutrition_match: record.map(|r| r.name.clone()),
                    category: record.map(|r| r.category),
                }
            })
            .collect()
    }

    /// Re-run deterministic checks on an existing recipe with new ingredients.
    fn reevaluate(&self, recipe: &Recipe, ingredients: Vec<DraftIngredient>, c: &Checked) -> Recipe {
        let lines = to_lines(&ingredients);
        let nutrition = calculate(&lines, recipe.servings, self.db.as_ref());
        let target_check: TargetCheck = check_recipe_targets(&nutrition, &c.prefs.targets, &c.assessment);
        let safety = check_recipe(ingredients.iter().map(|i| i.name.as_str()), self.db.as_ref(), &c.exclusions, c.prefs.diet.as_class());
        Recipe { ingredients: self.annotate(&ingredients, &c.prefs), nutrition, target_check, safety: safety.report, ..recipe.clone() }
    }

    pub async fn suggest_substitutions(&self, prefs: &Preferences, recipe: &Recipe, ingredient: &str) -> Result<Vec<SubstituteOption>, ServiceError> {
        let c = self.check(prefs)?;
        validate_client_recipe(recipe)?;
        let Some(line) = recipe.ingredients.iter().find(|i| i.name.eq_ignore_ascii_case(ingredient)) else {
            return Err(ServiceError::NotFound(format!("{ingredient} is not in this recipe")));
        };
        let ctx = self.context(&c.prefs, Vec::new(), 0, None);
        let mut drafts = match self.generator.suggest_substitutions(&ctx, recipe, &line.name).await {
            Ok(d) => d,
            Err(e @ (GenerationError::Authentication | GenerationError::RateLimited { .. })) => return Err(e.into()),
            Err(e) => {
                tracing::warn!(error = %e, "substitution generation failed; using dataset candidates");
                Vec::new()
            }
        };
        let in_recipe: Vec<String> = recipe.ingredients.iter().map(|i| i.name.clone()).collect();
        drafts.retain(|d| !d.name.eq_ignore_ascii_case(&line.name) && self.substitute_allowed(&d.name, &c));
        if drafts.len() < 2 {
            let extra = dataset_candidates(
                self.db.as_ref(),
                &CandidateQuery {
                    ingredient: &line.name,
                    quantity: line.quantity,
                    unit: line.unit,
                    user_ingredients: &c.prefs.ingredients,
                    recipe_ingredients: &in_recipe,
                    exclusions: &c.exclusions,
                    diet: c.prefs.diet.as_class(),
                    limit: 4,
                },
            );
            for e in extra {
                if !drafts.iter().any(|d| d.name.eq_ignore_ascii_case(&e.name)) {
                    drafts.push(e);
                }
            }
        }
        drafts.truncate(4);

        let before = calculate(&to_lines_r(&recipe.ingredients), recipe.servings, self.db.as_ref());
        let before_verifiable = before.status != crate::nutrition::NutritionStatus::Unverifiable;
        Ok(drafts
            .into_iter()
            .map(|d| {
                let swapped = replace_line(&recipe.ingredients, &line.name, &d);
                let after = calculate(&to_lines(&swapped), recipe.servings, self.db.as_ref());
                let ok = after.status != crate::nutrition::NutritionStatus::Unverifiable && before_verifiable;
                let mut reason = d.reason.clone();
                if self.db.lookup(&d.name).is_none() {
                    reason.push_str(" (nutrition unverified)");
                }
                SubstituteOption {
                    name: d.name,
                    quantity: d.quantity,
                    unit: d.unit,
                    reason,
                    per_serving_after: ok.then_some(after.per_serving),
                    calories_change_per_serving: ok.then(|| (after.per_serving.calories - before.per_serving.calories).round()),
                    protein_change_per_serving: ok.then(|| ((after.per_serving.protein_g - before.per_serving.protein_g) * 10.0).round() / 10.0),
                }
            })
            .collect())
    }

    /// Apply an accepted swap and recompute nutrition deterministically.
    pub fn swap_ingredient(
        &self,
        prefs: &Preferences,
        recipe: &Recipe,
        ingredient: &str,
        replacement: DraftIngredient,
    ) -> Result<Recipe, ServiceError> {
        let c = self.check(prefs)?;
        validate_client_recipe(recipe)?;
        let replacement = DraftIngredient { name: crate::validation::input::clean_term(&replacement.name).to_lowercase(), ..replacement };
        if replacement.name.is_empty() || !replacement.quantity.is_finite() || replacement.quantity <= 0.0 {
            return Err(ServiceError::Invalid(vec![FieldError {
                field: "replacement".into(),
                message: "needs a name and a positive quantity".into(),
            }]));
        }
        let Some(line) = recipe.ingredients.iter().find(|i| i.name.eq_ignore_ascii_case(ingredient)) else {
            return Err(ServiceError::NotFound(format!("{ingredient} is not in this recipe")));
        };
        match check_ingredient(&replacement.name, self.db.as_ref(), &c.exclusions) {
            IngredientSafety::Violates(v) => return Err(ServiceError::Unsafe(format!("Can't swap in {}: {}.", replacement.name, v.reason))),
            IngredientSafety::Unknown if c.exclusions.has_allergies() => {
                return Err(ServiceError::Unsafe(format!("Can't confirm {} is free of your allergens, so it wasn't swapped in.", replacement.name)))
            }
            _ => {}
        }
        if let Some(r) = self.db.lookup(&replacement.name)
            && !r.allows_diet(c.prefs.diet.as_class())
        {
            return Err(ServiceError::Unsafe(format!("{} doesn't fit your {} diet.", replacement.name, c.prefs.diet.label())));
        }

        let old_name = line.name.clone();
        let new_lines = replace_line(&recipe.ingredients, &old_name, &DraftSubstituteRef(&replacement).into());
        let mut updated = self.reevaluate(recipe, new_lines, &c);
        updated.steps = recipe.steps.iter().map(|s| replace_word_ci(s, &old_name, &replacement.name)).collect();
        updated.substitutions.retain(|h| !h.ingredient.eq_ignore_ascii_case(&old_name));
        updated.match_reasons.retain(|r| !r.starts_with("Swapped "));
        updated.match_reasons.push(format!("Swapped {old_name} for {}.", replacement.name));
        Ok(updated)
    }
}

impl MenuService {
    /// A recipe a member saves to their account: the same structural checks as
    /// `/substitutions`, nutrition recomputed from the ingredients with the
    /// dataset (client numbers are never kept) and dataset matches refreshed.
    /// The client's `target_check` survives only when its nutrition agreed with
    /// the recomputed numbers; otherwise it becomes `unverifiable`.
    pub fn recheck_saved_recipe(&self, recipe: &Recipe) -> Result<Recipe, ServiceError> {
        validate_client_recipe(recipe)?;
        let nutrition = calculate(&to_lines_r(&recipe.ingredients), recipe.servings, self.db.as_ref());
        let close = |a: &Macros, b: &Macros| {
            (a.calories - b.calories).abs() <= 1.0
                && (a.protein_g - b.protein_g).abs() <= 0.5
                && (a.carbs_g - b.carbs_g).abs() <= 0.5
                && (a.fat_g - b.fat_g).abs() <= 0.5
        };
        let agrees = recipe.nutrition.status == nutrition.status && close(&recipe.nutrition.per_serving, &nutrition.per_serving);
        let target_check = if agrees && nutrition.status != crate::nutrition::NutritionStatus::Unverifiable {
            recipe.target_check.clone()
        } else {
            TargetCheck {
                status: crate::recipes::model::TargetStatus::Unverifiable,
                calories_delta_pct: None,
                protein_delta_g: None,
                explanations: Vec::new(),
            }
        };
        let ingredients = recipe
            .ingredients
            .iter()
            .map(|i| {
                let record = self.db.lookup(&i.name);
                RecipeIngredient {
                    pantry_staple: record.is_some_and(|r| r.is_pantry_staple()),
                    nutrition_match: record.map(|r| r.name.clone()),
                    category: record.map(|r| r.category),
                    ..i.clone()
                }
            })
            .collect();
        Ok(Recipe { ingredients, nutrition, target_check, ..recipe.clone() })
    }
}

/// Recipes written per model call in a planned week. Small calls finish fast
/// and run side by side; one huge call per slot was the slow path.
pub const WEEK_CHUNK: usize = 3;
/// Model calls in flight at once while writing a week.
pub const WEEK_PARALLEL: usize = 8;

struct SlotJob {
    slot: MealSlot,
    share: f64,
    prefs: Preferences,
    plan: MealPlanContext,
}

/// The planner's dishes per slot.
type WeekDishes = Vec<(MealSlot, Vec<PlannedDish>)>;
/// One meal cell while a week is being assembled.
type Cell = Option<(Recipe, bool)>;
/// Per-chunk result: each named dish either passed the checks or was rejected with a reason.
type ChunkResult = (usize, Result<Vec<Result<Recipe, String>>, ServiceError>);

impl MenuService {
    /// Generate a multi-day plan sized to each slot's share of the daily targets.
    ///
    /// With a planning-capable generator (the LLM): one short call picks every
    /// dish name for the week, then recipes are written in small chunks in
    /// parallel, and only rejected dishes are retried (also in parallel).
    /// Otherwise (demo): one batch per slot, run concurrently.
    pub async fn generate_week(&self, req: &WeekRequest) -> Result<WeekPlan, ServiceError> {
        self.generate_week_with_stats(req).await.map(|(plan, _)| plan)
    }

    /// [`Self::generate_week`] plus how the week was produced.
    pub async fn generate_week_with_stats(&self, req: &WeekRequest) -> Result<(WeekPlan, WeekStats), ServiceError> {
        self.generate_week_observed(req, &|_| {}).await
    }

    /// [`Self::generate_week_with_stats`], reporting progress to `progress`.
    pub async fn generate_week_observed(&self, req: &WeekRequest, progress: ProgressFn<'_>) -> Result<(WeekPlan, WeekStats), ServiceError> {
        let slots = validate_cadence(&req.meal_slots, &req.daily_targets, req.days)?;
        let request = clean_request(req.request.as_deref()).map_err(ServiceError::Invalid)?;
        let days = req.days;
        let shares = slot_shares(&slots);
        let jobs: Vec<SlotJob> = shares
            .iter()
            .map(|&(slot, share)| {
                let mut prefs = req.preferences.clone();
                prefs.targets = slot_targets(&req.daily_targets, share);
                let plan = MealPlanContext {
                    slot,
                    selected_slots: slots.clone(),
                    daily_targets: Some(req.daily_targets.clone()),
                    share: Some(share),
                    all_shares: shares.clone(),
                    days,
                    request: request.clone(),
                };
                SlotJob { slot, share, prefs, plan }
            })
            .collect();
        let rules = VarietyRules::for_plan(jobs.len(), days);
        let mut stats = WeekStats::default();

        let base = self.check(&jobs[0].prefs)?;
        let mut plan_ctx = self.context(&base.prefs, req.avoid_recipe_names.clone(), req.variation, None);
        plan_ctx.user_request = request.clone();
        let slot_targets_list: Vec<(MealSlot, NutritionTargets)> = jobs.iter().map(|j| (j.slot, j.prefs.targets.clone())).collect();

        let catalog_names = match self.catalog() {
            Some(cat) => self.catalog_week_names(cat, req, &jobs, days, rules, &mut stats, progress, &plan_ctx).await?,
            None => None,
        };
        let mut grid = match catalog_names {
            Some(names) => self.week_from_names(req, &jobs, names, days, &mut stats, progress).await?,
            None => {
                // Plan dish names; retry with explicit feedback while variety rules are broken.
                let mut best: Option<(usize, WeekDishes)> = None;
                let mut planner_error: Option<GenerationError> = None;
                let mut planner_supported = true;
                let attempts = if self.variety { PLAN_ATTEMPTS } else { 1 };
                for attempt in 0..attempts {
                    if planner_supported {
                        progress(WeekProgress::Planning { attempt: attempt + 1 });
                    }
                    match self.generator.plan_week(&plan_ctx, &slot_targets_list, days, rules.max_per_week).await {
                        Ok(Some(plan)) => {
                            stats.planner_attempts += 1;
                            let labels = self.plan_labels(&jobs, &plan);
                            let bad = if self.variety { variety::cells_to_replace(&labels, rules).len() } else { 0 };
                            if best.as_ref().is_none_or(|(n, _)| bad < *n) {
                                best = Some((bad, plan));
                            }
                            if bad == 0 || attempt + 1 == attempts {
                                break;
                            }
                            let feedback = variety::describe(&variety::check(&labels, rules), &slots, rules);
                            tracing::info!(%feedback, "week plan breaks variety rules; asking again");
                            stats.planner_feedback.push(feedback.clone());
                            plan_ctx.retry_feedback = Some(feedback);
                            plan_ctx.variation = plan_ctx.variation.wrapping_add(17);
                        }
                        Ok(None) => {
                            planner_supported = false;
                            break;
                        }
                        Err(e @ (GenerationError::Authentication | GenerationError::RateLimited { .. } | GenerationError::Timeout)) => {
                            return Err(e.into())
                        }
                        Err(e) => {
                            tracing::warn!(error = %e, "week planning failed");
                            planner_error = Some(e);
                            break;
                        }
                    }
                }
                match best {
                    Some((bad, plan)) => {
                        stats.path = "planned".into();
                        stats.plan_variety_cells = bad;
                        let names = plan.into_iter().map(|(slot, dishes)| (slot, dishes.into_iter().map(|d| d.name).collect())).collect();
                        self.week_from_names(req, &jobs, names, days, &mut stats, progress).await?
                    }
                    None => {
                        stats.path = if planner_supported && planner_error.is_some() { "batches_after_plan_error" } else { "batches" }.into();
                        self.week_by_batches(req, &jobs, days, progress).await?
                    }
                }
            }
        };
        if self.variety {
            progress(WeekProgress::Checking);
            self.enforce_variety(req, &jobs, &mut grid, rules, &mut stats, progress).await?;
        }
        let plan = self.assemble_week(req, &slots, &jobs, grid, days)?;
        tracing::info!(
            path = %stats.path,
            planner_attempts = stats.planner_attempts,
            rejected = stats.dishes_rejected,
            variety_before = stats.variety_cells_before,
            variety_after = stats.variety_cells_after,
            "week generated"
        );
        Ok((plan, stats))
    }

    /// Choose the week's dishes from the catalog: the model picks from a
    /// shortlist per slot (or, if planning fails, the best-ranked options are
    /// used), then variety rules are enforced deterministically. `None` when
    /// some slot has too few catalog dishes for these preferences.
    #[allow(clippy::too_many_arguments)]
    async fn catalog_week_names(
        &self,
        cat: &Catalog,
        req: &WeekRequest,
        jobs: &[SlotJob],
        days: usize,
        rules: VarietyRules,
        stats: &mut WeekStats,
        progress: ProgressFn<'_>,
        base_ctx: &GenerationContext,
    ) -> Result<Option<Vec<(MealSlot, Vec<String>)>>, ServiceError> {
        let terms = jobs.first().and_then(|j| j.plan.request.as_deref()).map(RequestTerms::parse);
        let mut options: Vec<Vec<&Dish>> = Vec::new();
        for job in jobs {
            let c = self.check(&job.prefs)?;
            let mut opts = self.slot_options(cat, &c, job.slot, &req.avoid_recipe_names, &[], req.variation, days * 2, terms.as_ref());
            // Dishes the request names go first, even if they were used before.
            let named = self.named_dishes(cat, &c, job.slot, job.plan.request.as_deref(), false);
            opts.retain(|d| !named.iter().any(|n| n.id == d.id));
            let opts: Vec<&Dish> = named.into_iter().chain(opts).collect();
            if opts.len() < CATALOG_MIN_OPTIONS {
                tracing::info!(slot = job.slot.label(), options = opts.len(), "too few catalog dishes; using free generation");
                return Ok(None);
            }
            options.push(opts);
        }
        stats.catalog = true;
        let shown = (days * 3).clamp(12, CATALOG_SHORTLIST);
        let mut ctx = base_ctx.clone();
        ctx.dish_options = jobs.iter().zip(&options).map(|(j, o)| (j.slot, o.iter().take(shown).map(|d| d.brief()).collect())).collect();
        let slot_targets: Vec<(MealSlot, NutritionTargets)> = jobs.iter().map(|j| (j.slot, j.prefs.targets.clone())).collect();
        let mut picks: Vec<Vec<Option<Pick>>> = jobs.iter().map(|_| vec![None; days]).collect();
        let request_text = jobs.first().and_then(|j| j.plan.request.as_deref()).map(crate::recipes::catalog::key).unwrap_or_default();

        progress(WeekProgress::Planning { attempt: 1 });
        match self.generator.plan_week(&ctx, &slot_targets, days, rules.max_per_week).await {
            Ok(Some(plan)) => {
                stats.planner_attempts = 1;
                stats.path = "catalog".into();
                for (j, job) in jobs.iter().enumerate() {
                    let Some((_, dishes)) = plan.iter().find(|(s, _)| *s == job.slot) else { continue };
                    for (d, pd) in dishes.iter().take(days).enumerate() {
                        let in_catalog = cat.find(&pd.name);
                        let hit = match in_catalog {
                            Some(x) => options[j].iter().take(shown).find(|o| o.id == x.id).map(|o| Pick::Dish(o)),
                            // A dish the person asked for by name that the catalog doesn't have.
                            None => {
                                let k = crate::recipes::catalog::key(&pd.name);
                                (k.len() >= 4 && format!(" {request_text} ").contains(&format!(" {k} ")))
                                    .then(|| Pick::Custom { name: pd.name.clone(), protein: pd.main_protein.clone() })
                            }
                        };
                        if hit.is_none() {
                            stats.off_catalog += 1;
                        }
                        picks[j][d] = hit;
                    }
                }
            }
            Ok(None) => stats.path = "catalog_auto".into(),
            Err(e @ (GenerationError::Authentication | GenerationError::RateLimited { .. } | GenerationError::Timeout)) => return Err(e.into()),
            Err(e) => {
                tracing::warn!(error = %e, "week planning failed; choosing catalog dishes automatically");
                stats.path = "catalog_auto".into();
            }
        }
        stats.plan_variety_cells = repair_picks(&mut picks, &options, rules);
        Ok(Some(jobs.iter().zip(picks).map(|(job, row)| (job.slot, row.into_iter().flatten().map(|p| p.name().to_string()).collect())).collect()))
    }

    /// Planner labels as variety cells (slot index follows `jobs`).
    fn plan_labels(&self, jobs: &[SlotJob], plan: &[(MealSlot, Vec<PlannedDish>)]) -> Vec<Labeled> {
        let mut out = Vec::new();
        for (j, job) in jobs.iter().enumerate() {
            if let Some((_, dishes)) = plan.iter().find(|(s, _)| *s == job.slot) {
                for (d, dish) in dishes.iter().enumerate() {
                    let protein = dish.main_protein.as_deref().and_then(|p| variety::protein_key(p, self.db.as_ref()));
                    out.push(Labeled { slot: j, day: d, protein });
                }
            }
        }
        out
    }

    /// Variety cells from the written recipes (main protein from ingredient weights).
    fn recipe_labels(&self, grid: &[Vec<Cell>]) -> Vec<Labeled> {
        let mut out = Vec::new();
        for (j, row) in grid.iter().enumerate() {
            for (d, cell) in row.iter().enumerate() {
                if let Some((r, _)) = cell {
                    out.push(Labeled { slot: j, day: d, protein: self.protein_of(r) });
                }
            }
        }
        out
    }

    /// Replace dishes whose main protein breaks the variety rules, in parallel,
    /// telling each replacement which proteins to avoid. A replacement is kept
    /// only if it actually fixes the cell.
    async fn enforce_variety(
        &self,
        req: &WeekRequest,
        jobs: &[SlotJob],
        grid: &mut [Vec<Cell>],
        rules: VarietyRules,
        stats: &mut WeekStats,
        progress: ProgressFn<'_>,
    ) -> Result<(), ServiceError> {
        use futures::StreamExt;

        stats.variety_cells_before = variety::cells_to_replace(&self.recipe_labels(grid), rules).len();
        // Replacements run in parallel and can converge on the same "free"
        // protein; a second round fixes cells the first round couldn't.
        for round in 0..VARIETY_ROUNDS {
            let labels = self.recipe_labels(grid);
            let todo = variety::cells_to_replace(&labels, rules);
            if todo.is_empty() {
                break;
            }
            let mut kept: Vec<Labeled> = labels.iter().filter(|l| !todo.contains(&(l.slot, l.day))).cloned().collect();
            let mut taken: Vec<String> = grid.iter().flatten().flatten().map(|(r, _)| r.name.clone()).collect();
            taken.extend(req.avoid_recipe_names.iter().cloned());

            let kept_ref = &kept;
            let taken_ref = &taken;
            let total = todo.len();
            let mut done = 0;
            progress(WeekProgress::Fixing { done, total });
            let mut results: Vec<((usize, usize), Result<Recipe, ServiceError>)> = futures::stream::iter(todo.clone().into_iter().enumerate())
                .map(move |(i, (j, d))| {
                    let forbidden = variety::forbidden_for(kept_ref, j, d, rules);
                    let avoid = taken_ref.clone();
                    let variation = req.variation.wrapping_add(9_000 + (round as u64) * 31_337 + i as u64 * 7_919);
                    async move { ((j, d), self.regen_inner(&jobs[j].prefs, avoid, variation, Some(jobs[j].plan.clone()), forbidden).await) }
                })
                .buffer_unordered(WEEK_PARALLEL)
                .inspect(|_| {
                    done += 1;
                    progress(WeekProgress::Fixing { done, total });
                })
                .collect()
                .await;

            results.sort_by_key(|((j, d), _)| (*d, *j));
            for ((j, d), r) in results {
                let original = labels.iter().find(|l| l.slot == j && l.day == d).cloned();
                match r {
                    Ok(recipe) => {
                        let protein = self.protein_of(&recipe);
                        let forbidden = variety::forbidden_for(&kept, j, d, rules);
                        let fixes = protein.as_ref().is_none_or(|p| !forbidden.contains(p));
                        let fresh = !taken.iter().any(|n| n.eq_ignore_ascii_case(&recipe.name));
                        if fixes && fresh {
                            taken.push(recipe.name.clone());
                            kept.push(Labeled { slot: j, day: d, protein });
                            grid[j][d] = Some((recipe, false));
                            stats.variety_replaced += 1;
                            continue;
                        }
                    }
                    Err(ServiceError::Generation(GenerationError::Authentication)) => return Err(GenerationError::Authentication.into()),
                    Err(e) => tracing::warn!(error = %e, "variety replacement failed"),
                }
                if let Some(o) = original {
                    kept.push(o);
                }
            }
        }
        stats.variety_cells_after = variety::cells_to_replace(&self.recipe_labels(grid), rules).len();
        Ok(())
    }

    async fn week_from_names(
        &self,
        req: &WeekRequest,
        jobs: &[SlotJob],
        names: Vec<(MealSlot, Vec<String>)>,
        days: usize,
        stats: &mut WeekStats,
        progress: ProgressFn<'_>,
    ) -> Result<Vec<Vec<Cell>>, ServiceError> {
        use futures::StreamExt;

        struct Chunk {
            job: usize,
            days: Vec<usize>,
            names: Vec<String>,
        }
        let mut chunks = Vec::new();
        for (j, job) in jobs.iter().enumerate() {
            let list = names.iter().find(|(s, _)| *s == job.slot).map(|(_, n)| n.clone()).unwrap_or_default();
            let idx: Vec<usize> = (0..days.min(list.len())).collect();
            for part in idx.chunks(WEEK_CHUNK) {
                chunks.push(Chunk { job: j, days: part.to_vec(), names: part.iter().map(|d| list[*d].clone()).collect() });
            }
        }

        let chunks_ref = &chunks;
        let total: usize = chunks.iter().map(|c| c.names.len()).sum();
        let mut done = 0;
        progress(WeekProgress::Writing { done, total });
        let results: Vec<ChunkResult> = futures::stream::iter(0..chunks.len())
            .map(move |k| {
                let ch = &chunks_ref[k];
                let variation = req.variation.wrapping_add(k as u64 * 31);
                async move { (k, self.write_chunk(&jobs[ch.job], &ch.names, variation).await) }
            })
            .buffer_unordered(WEEK_PARALLEL)
            .inspect(|(k, _)| {
                done += chunks_ref[*k].names.len();
                progress(WeekProgress::Writing { done, total });
            })
            .collect()
            .await;

        let mut grid: Vec<Vec<Cell>> = jobs.iter().map(|_| vec![None; days]).collect();
        let mut failed: Vec<(usize, usize)> = Vec::new();
        for (k, result) in results {
            let ch = &chunks[k];
            match result {
                Ok(recipes) => {
                    for (d, r) in ch.days.iter().zip(recipes) {
                        match r {
                            Ok(recipe) => grid[ch.job][*d] = Some((recipe, false)),
                            Err(reason) => {
                                tracing::info!(%reason, "planned dish rejected");
                                failed.push((ch.job, *d));
                            }
                        }
                    }
                }
                Err(ServiceError::Generation(GenerationError::Authentication)) => return Err(GenerationError::Authentication.into()),
                Err(e) => {
                    tracing::warn!(error = %e, slot = jobs[ch.job].slot.label(), "chunk failed");
                    failed.extend(ch.days.iter().map(|d| (ch.job, *d)));
                }
            }
        }

        stats.dishes_rejected = failed.len();
        if !failed.is_empty() {
            // Replace only the failed cells, in parallel, avoiding every dish already in the week.
            let mut taken: Vec<String> = names.iter().flat_map(|(_, n)| n.clone()).collect();
            taken.extend(req.avoid_recipe_names.iter().cloned());
            let taken_ref = &taken;
            let total = failed.len();
            let mut done = 0;
            progress(WeekProgress::Fixing { done, total });
            let retries: Vec<((usize, usize), Result<Recipe, ServiceError>)> = futures::stream::iter(failed.clone().into_iter().enumerate())
                .map(move |(i, (j, d))| {
                    let avoid = taken_ref.clone();
                    let variation = req.variation.wrapping_add(5_000 + i as u64 * 104_729);
                    async move { ((j, d), self.regen_inner(&jobs[j].prefs, avoid, variation, Some(jobs[j].plan.clone()), Vec::new()).await) }
                })
                .buffer_unordered(WEEK_PARALLEL)
                .inspect(|_| {
                    done += 1;
                    progress(WeekProgress::Fixing { done, total });
                })
                .collect()
                .await;
            for ((j, d), r) in retries {
                match r {
                    Ok(recipe) if !taken.iter().any(|n| n.eq_ignore_ascii_case(&recipe.name)) => {
                        taken.push(recipe.name.clone());
                        grid[j][d] = Some((recipe, false));
                        stats.dishes_replaced += 1;
                    }
                    Ok(_) => {}
                    Err(ServiceError::Generation(GenerationError::Authentication)) => return Err(GenerationError::Authentication.into()),
                    Err(e) => tracing::warn!(error = %e, "replacement failed"),
                }
            }
        }
        Ok(grid)
    }

    /// Write one chunk of named dishes and run each through the usual checks.
    async fn write_chunk(&self, job: &SlotJob, names: &[String], variation: u64) -> Result<Vec<Result<Recipe, String>>, ServiceError> {
        let c = self.check(&job.prefs)?.with_request(Some(&job.plan));
        let mut ctx = self.context(&c.prefs, Vec::new(), variation, Some(job.plan.clone()));
        if let Some(cat) = self.catalog() {
            ctx.dish_notes = names.iter().filter_map(|n| cat.find(n).map(|d| (n.clone(), d.notes()))).collect();
        }
        let drafts = self.generator.write_named(&ctx, names).await?;
        Ok(names
            .iter()
            .map(|n| match drafts.iter().find(|d| d.name.eq_ignore_ascii_case(n)) {
                Some(d) => self.finalize(d.clone(), &c),
                None => Err(format!("{n} was not returned")),
            })
            .collect())
    }

    /// Slot-by-slot generation for generators without a planning step.
    async fn week_by_batches(
        &self,
        req: &WeekRequest,
        jobs: &[SlotJob],
        days: usize,
        progress: ProgressFn<'_>,
    ) -> Result<Vec<Vec<Cell>>, ServiceError> {
        use futures::StreamExt;

        let total = jobs.len() * days;
        let mut done = 0;
        progress(WeekProgress::Writing { done, total });
        let mut results: Vec<(usize, Result<Menu, ServiceError>)> = futures::stream::iter(0..jobs.len())
            .map(move |i| {
                let job = &jobs[i];
                async move {
                    (
                        i,
                        self.menu_inner(
                            &job.prefs,
                            req.avoid_recipe_names.clone(),
                            req.variation.wrapping_add(i as u64 * 7_919),
                            days,
                            Some(job.plan.clone()),
                        )
                        .await,
                    )
                }
            })
            .buffer_unordered(jobs.len().max(1))
            .inspect(|_| {
                done += days;
                progress(WeekProgress::Writing { done, total });
            })
            .collect()
            .await;
        results.sort_by_key(|(i, _)| *i);
        let results = results.into_iter().map(|(_, r)| r);

        let mut seen: Vec<String> = Vec::new();
        let mut grid: Vec<Vec<Cell>> = Vec::new();
        for (job, result) in jobs.iter().zip(results) {
            let menu = result.map_err(|e| label_slot(e, job.slot))?;
            let mut recipes: Vec<Recipe> = Vec::new();
            for r in menu.recipes {
                if !seen.iter().any(|n| n.eq_ignore_ascii_case(&r.name)) {
                    seen.push(r.name.clone());
                    recipes.push(r);
                }
            }
            // Fill gaps left by cross-slot duplicates or rejected drafts.
            let mut attempt = 0;
            while recipes.len() < days && attempt < days {
                attempt += 1;
                let variation = req.variation.wrapping_add(1_000 + attempt as u64 * 104_729);
                match self.regen_inner(&job.prefs, seen.clone(), variation, Some(job.plan.clone()), Vec::new()).await {
                    Ok(r) => {
                        seen.push(r.name.clone());
                        recipes.push(r);
                    }
                    Err(ServiceError::NoAcceptableRecipe(_)) => break,
                    Err(ServiceError::Generation(e)) if !recipes.is_empty() => {
                        tracing::warn!(error = %e, slot = job.slot.label(), "could not top up slot");
                        break;
                    }
                    Err(e) => return Err(label_slot(e, job.slot)),
                }
            }
            let mut row: Vec<Cell> = recipes.into_iter().map(|r| Some((r, false))).collect();
            row.resize(days, None);
            grid.push(row);
        }
        Ok(grid)
    }

    /// Fill empty cells by repeating the slot's other dishes, then build days.
    fn assemble_week(
        &self,
        req: &WeekRequest,
        slots: &[MealSlot],
        jobs: &[SlotJob],
        mut grid: Vec<Vec<Cell>>,
        days: usize,
    ) -> Result<WeekPlan, ServiceError> {
        let mut warnings = assess_targets(&req.daily_targets).warnings;
        for (job, row) in jobs.iter().zip(grid.iter_mut()) {
            let distinct: Vec<Recipe> = row.iter().flatten().map(|(r, _)| r.clone()).collect();
            if distinct.is_empty() {
                return Err(ServiceError::NoAcceptableRecipe(format!(
                    "No {} recipe passed the safety and preference checks.",
                    job.slot.label().to_lowercase()
                )));
            }
            if distinct.len() < days {
                warnings.push(format!(
                    "{}: only {} distinct recipe{} fit these preferences, so some repeat during the week.",
                    job.slot.label(),
                    distinct.len(),
                    if distinct.len() == 1 { "" } else { "s" }
                ));
            }
            for (k, cell) in row.iter_mut().filter(|c| c.is_none()).enumerate() {
                let mut r = distinct[k % distinct.len()].clone();
                r.id = uuid::Uuid::new_v4().to_string();
                *cell = Some((r, true));
            }
        }
        let day_plans = (0..days)
            .map(|d| DayPlan {
                index: d,
                name: DAY_NAMES[d].to_string(),
                meals: jobs
                    .iter()
                    .zip(grid.iter())
                    .map(|(job, row)| {
                        let (recipe, repeat) = row[d].clone().expect("every cell filled");
                        PlannedMeal { slot: job.slot, share: round3(job.share), targets: job.prefs.targets.clone(), recipe, repeat }
                    })
                    .collect(),
            })
            .collect();
        warnings.dedup();
        Ok(WeekPlan {
            id: uuid::Uuid::new_v4().to_string(),
            days: day_plans,
            slot_shares: slot_share_table(&req.daily_targets, slots),
            meal_slots: slots.to_vec(),
            daily_targets: req.daily_targets.clone(),
            source: self.generator.source(),
            warnings,
        })
    }

    /// Regenerate one meal of a day. Its target is what the day still needs
    /// after the other meals, kept within a band around the slot's share.
    pub async fn swap_week_meal(&self, req: &WeekSwapRequest) -> Result<PlannedMeal, ServiceError> {
        let slots = validate_cadence(&req.meal_slots, &req.daily_targets, 1)?;
        if !slots.contains(&req.slot) {
            return Err(ServiceError::Invalid(vec![FieldError { field: "slot".into(), message: "must be one of the selected meal slots".into() }]));
        }
        let valid = |m: &Macros| [m.calories, m.protein_g, m.carbs_g, m.fat_g].iter().all(|v| v.is_finite() && *v >= 0.0) && m.calories <= 10_000.0;
        if req.other_meals.len() >= slots.len() || !req.other_meals.iter().all(valid) {
            return Err(ServiceError::Invalid(vec![FieldError {
                field: "other_meals".into(),
                message: "must list the per-serving macros of the day's other meals".into(),
            }]));
        }
        let shares = slot_shares(&slots);
        let share = shares.iter().find(|(s, _)| *s == req.slot).map(|(_, v)| *v).unwrap_or(0.0);
        let nominal = slot_targets(&req.daily_targets, share);
        let targets = remaining_targets(&req.daily_targets, &nominal, &req.other_meals);
        let mut prefs = req.preferences.clone();
        prefs.targets = targets.clone();
        let plan = MealPlanContext {
            slot: req.slot,
            selected_slots: slots.clone(),
            daily_targets: Some(req.daily_targets.clone()),
            share: Some(share),
            all_shares: shares,
            days: 1,
            request: clean_request(req.request.as_deref()).map_err(ServiceError::Invalid)?,
        };
        // Keep the day varied: don't build the replacement around a protein the other meals already use.
        let mut avoid_proteins: Vec<String> = Vec::new();
        for r in req.other_recipes.iter().take(3) {
            validate_client_recipe(r)?;
            let lines = to_lines_r(&r.ingredients);
            let recomputed = Recipe { nutrition: calculate(&lines, r.servings, self.db.as_ref()), ..r.clone() };
            if let Some(p) = self.protein_of(&recomputed) {
                avoid_proteins.push(p);
            }
        }
        let recipe = self.regen_inner(&prefs, req.avoid_recipe_names.clone(), req.variation, Some(plan), avoid_proteins).await?;
        Ok(PlannedMeal { slot: req.slot, share: round3(share), targets, recipe, repeat: false })
    }
}

/// A planned cell: a catalog dish, or a dish the person asked for by name
/// that the catalog doesn't have.
#[derive(Debug, Clone)]
enum Pick<'d> {
    Dish(&'d Dish),
    Custom { name: String, protein: Option<String> },
}

impl Pick<'_> {
    fn name(&self) -> &str {
        match self {
            Pick::Dish(d) => &d.name,
            Pick::Custom { name, .. } => name,
        }
    }
    fn key(&self) -> String {
        match self {
            Pick::Dish(d) => d.id.clone(),
            Pick::Custom { name, .. } => crate::recipes::catalog::key(name),
        }
    }
    fn protein(&self) -> Option<String> {
        match self {
            Pick::Dish(d) => d.main_protein.clone(),
            Pick::Custom { protein, .. } => protein.clone(),
        }
    }
}

/// Make the chosen dishes distinct and within the variety rules, keeping the
/// planner's picks where they already fit and always keeping dishes the person
/// asked for by name. Cells are filled day by day from each slot's ranked
/// options; if nothing fits, an unused dish, then any dish. Returns how many
/// cells were changed.
fn repair_picks<'d>(picks: &mut [Vec<Option<Pick<'d>>>], options: &[Vec<&'d Dish>], rules: VarietyRules) -> usize {
    use std::collections::{HashMap, HashSet};
    let days = picks.first().map(|r| r.len()).unwrap_or(0);
    let mut used: HashSet<String> = HashSet::new();
    let mut week: HashMap<String, usize> = HashMap::new();
    let mut changed = 0;
    for d in 0..days {
        let mut today: HashMap<String, usize> = HashMap::new();
        for j in 0..picks.len() {
            let fits = |x: &Pick<'d>, used: &HashSet<String>, today: &HashMap<String, usize>, week: &HashMap<String, usize>| {
                !used.contains(&x.key())
                    && x.protein().is_none_or(|p| {
                        today.get(&p).copied().unwrap_or(0) < rules.max_per_day && week.get(&p).copied().unwrap_or(0) < rules.max_per_week
                    })
            };
            let original = picks[j][d].clone();
            let choice = match original.clone() {
                Some(custom @ Pick::Custom { .. }) => Some(custom),
                other => other
                    .filter(|x| fits(x, &used, &today, &week))
                    .or_else(|| options[j].iter().map(|o| Pick::Dish(o)).find(|x| fits(x, &used, &today, &week)))
                    .or_else(|| options[j].iter().map(|o| Pick::Dish(o)).find(|x| !used.contains(&x.key())))
                    .or_else(|| options[j].first().map(|o| Pick::Dish(o))),
            };
            if choice.as_ref().map(|c| c.key()) != original.as_ref().map(|c| c.key()) {
                changed += 1;
            }
            if let Some(c) = &choice {
                used.insert(c.key());
                if let Some(p) = c.protein() {
                    *today.entry(p.clone()).or_default() += 1;
                    *week.entry(p).or_default() += 1;
                }
            }
            picks[j][d] = choice;
        }
    }
    changed
}

/// Generated text must be plain recipe text: no links, markup or code, which
/// would only appear if the model followed instructions smuggled into a request.
fn unsafe_output(d: &DraftRecipe) -> Option<&'static str> {
    let fields = std::iter::once(d.name.as_str())
        .chain(std::iter::once(d.description.as_str()))
        .chain(d.steps.iter().map(String::as_str))
        .chain(d.match_reasons.iter().map(String::as_str))
        .chain(d.ingredients.iter().map(|i| i.name.as_str()));
    for f in fields {
        let lower = f.to_lowercase();
        if lower.contains("http://") || lower.contains("https://") || lower.contains("www.") {
            return Some("recipes can't contain links");
        }
        if lower.contains("<script") || lower.contains("</") || lower.contains("```") || lower.contains("<|") {
            return Some("recipes can't contain markup or code");
        }
    }
    None
}

fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

fn label_slot(e: ServiceError, slot: MealSlot) -> ServiceError {
    match e {
        ServiceError::NoAcceptableRecipe(m) => ServiceError::NoAcceptableRecipe(format!("{}: {m}", slot.label())),
        other => other,
    }
}

struct DraftSubstituteRef<'a>(&'a DraftIngredient);

impl From<DraftSubstituteRef<'_>> for crate::ai::DraftSubstitute {
    fn from(r: DraftSubstituteRef<'_>) -> Self {
        crate::ai::DraftSubstitute { name: r.0.name.clone(), quantity: r.0.quantity, unit: r.0.unit, reason: String::new() }
    }
}

fn to_lines(ings: &[DraftIngredient]) -> Vec<QuantifiedIngredient> {
    ings.iter().map(|i| QuantifiedIngredient { name: i.name.clone(), quantity: i.quantity, unit: i.unit }).collect()
}

fn to_lines_r(ings: &[RecipeIngredient]) -> Vec<QuantifiedIngredient> {
    ings.iter().map(|i| QuantifiedIngredient { name: i.name.clone(), quantity: i.quantity, unit: i.unit }).collect()
}

fn replace_line(ings: &[RecipeIngredient], old: &str, new: &crate::ai::DraftSubstitute) -> Vec<DraftIngredient> {
    ings.iter()
        .map(|i| {
            if i.name.eq_ignore_ascii_case(old) {
                DraftIngredient { name: new.name.clone(), quantity: new.quantity, unit: new.unit }
            } else {
                DraftIngredient { name: i.name.clone(), quantity: i.quantity, unit: i.unit }
            }
        })
        .collect()
}

/// Case-insensitive replacement of `old` in step text (ASCII case folding).
fn replace_word_ci(text: &str, old: &str, new: &str) -> String {
    if old.is_empty() {
        return text.to_string();
    }
    let lower = text.to_ascii_lowercase();
    let needle = old.to_ascii_lowercase();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while let Some(pos) = lower[i..].find(&needle) {
        out.push_str(&text[i..i + pos]);
        out.push_str(new);
        i += pos + needle.len();
    }
    out.push_str(&text[i..]);
    out
}
