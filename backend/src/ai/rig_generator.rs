//! LLM-backed [`RecipeGenerator`] built on Rig.
//!
//! The generator talks to a [`CompletionBackend`]; [`RigBackend`] is the only
//! code that touches Rig types. Tests substitute a scripted backend to cover
//! parsing, retries and error mapping without network access.

use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use rig_core::completion::CompletionRequest;
use rig_core::operation::Completion;
use rig_core::structured_output::{prompted_augmentation, AUGMENTATION_SEPARATOR};
use rig_core::{DynModel, ErrorKind, ProviderError};
use schemars::JsonSchema;
use serde::de::DeserializeOwned;

use super::prompt_set::PromptSet;
use super::prompts::{menu_prompt, named_recipes_prompt, single_recipe_prompt, substitution_prompt, week_plan_prompt};
use super::providers::ProviderProfile;
use super::schema::{check_dish_name, clean_name, parse_response, response_schema, LlmMenu, LlmSubstitutes, LlmWeekPlan};
use super::usage::UsageMeter;
use super::{DraftRecipe, DraftSubstitute, GenerationContext, GenerationError, PlannedDish, RecipeGenerator};
use crate::recipes::model::{GenerationMode, GenerationSource, MealSlot, NutritionTargets, Recipe};

/// One structured completion request, provider-neutral.
#[derive(Debug, Clone)]
pub struct LlmCall {
    pub preamble: String,
    pub prompt: String,
    pub schema: schemars::Schema,
}

#[async_trait]
pub trait CompletionBackend: Send + Sync {
    fn vendor(&self) -> &str;
    fn model(&self) -> &str;
    async fn complete(&self, call: LlmCall) -> Result<String, GenerationError>;
}

/// Rig completion model plus the provider's adaptation profile.
pub struct RigBackend {
    model: DynModel<Completion>,
    model_id: String,
    profile: ProviderProfile,
    meter: Option<Arc<UsageMeter>>,
}

impl RigBackend {
    pub fn new(model: DynModel<Completion>, model_id: impl Into<String>, profile: ProviderProfile) -> Self {
        Self { model, model_id: model_id.into(), profile, meter: None }
    }

    /// Record provider-reported token usage into `meter`.
    pub fn with_meter(mut self, meter: Arc<UsageMeter>) -> Self {
        self.meter = Some(meter);
        self
    }
}

#[async_trait]
impl CompletionBackend for RigBackend {
    fn vendor(&self) -> &str {
        &self.profile.vendor
    }

    fn model(&self) -> &str {
        &self.model_id
    }

    async fn complete(&self, call: LlmCall) -> Result<String, GenerationError> {
        let mut preamble = call.preamble;
        if !self.profile.native_structured_output {
            let schema_text = serde_json::to_string(&call.schema).unwrap_or_default();
            preamble.push_str(AUGMENTATION_SEPARATOR);
            preamble.push_str(&prompted_augmentation(&schema_text));
        }
        let mut request = CompletionRequest::new(call.prompt).preamble(preamble);
        if self.profile.native_structured_output {
            request = request.output_schema(call.schema);
        }
        if let Some(max) = self.profile.max_tokens {
            request = request.max_tokens(max);
        }
        let response = self.model.call(request).await.map_err(|e| {
            let mapped = map_provider_error(&e);
            tracing::warn!(error = %truncate(&e.to_string(), 300), mapped = %mapped, "provider call failed");
            mapped
        })?;
        if let Some(m) = &self.meter {
            m.record_tokens(response.usage.input_tokens, response.usage.output_tokens);
        }
        tracing::debug!(input = ?response.usage.input_tokens, output = ?response.usage.output_tokens, "provider call");
        Ok(response.text())
    }
}

fn truncate(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// Normalize Rig's provider errors into application errors. Messages are
/// generic so provider bodies never reach clients.
pub fn map_provider_error(e: &ProviderError) -> GenerationError {
    match e {
        ProviderError::InvalidAuthentication(_) => GenerationError::Authentication,
        ProviderError::ProviderResponse(r) => match r.status.map(|s| s.as_u16()) {
            Some(429) => GenerationError::RateLimited {
                retry_after_secs: r
                    .headers
                    .as_ref()
                    .and_then(|h| h.get("retry-after"))
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.trim().parse::<u64>().ok()),
            },
            Some(401 | 403) => GenerationError::Authentication,
            Some(408 | 504) => GenerationError::Timeout,
            Some(code) => GenerationError::Provider(format!("provider returned HTTP {code}")),
            None => GenerationError::Provider("provider returned an error".into()),
        },
        ProviderError::Truncated => GenerationError::InvalidResponse("response was truncated".into()),
        _ => match e.kind() {
            ErrorKind::Timeout => GenerationError::Timeout,
            ErrorKind::Json | ErrorKind::Response => GenerationError::InvalidResponse("unreadable provider response".into()),
            ErrorKind::Http => GenerationError::Provider("could not reach the model provider".into()),
            _ => GenerationError::Provider("model provider request failed".into()),
        },
    }
}

pub struct LlmRecipeGenerator<B: CompletionBackend> {
    backend: B,
    timeout: Duration,
    max_attempts: u32,
    prompts: Arc<PromptSet>,
    meter: Option<Arc<UsageMeter>>,
    limiter: Option<Arc<tokio::sync::Semaphore>>,
}

impl<B: CompletionBackend> LlmRecipeGenerator<B> {
    pub fn new(backend: B, timeout: Duration, max_attempts: u32) -> Self {
        Self { backend, timeout, max_attempts: max_attempts.max(1), prompts: Arc::new(PromptSet::default()), meter: None, limiter: None }
    }

    /// Cap concurrent provider calls across all requests at `max` (0 = no cap).
    pub fn with_max_inflight(mut self, max: usize) -> Self {
        self.limiter = (max > 0).then(|| Arc::new(tokio::sync::Semaphore::new(max)));
        self
    }

    pub fn with_prompts(mut self, prompts: PromptSet) -> Self {
        self.prompts = Arc::new(prompts);
        self
    }

    /// Count calls and invalid responses into `meter`.
    pub fn with_meter(mut self, meter: Arc<UsageMeter>) -> Self {
        self.meter = Some(meter);
        self
    }

    pub fn prompt_version(&self) -> &str {
        &self.prompts.version
    }

    /// Call the backend, parse into `T`, convert, retrying with feedback on
    /// invalid output and once on transient provider failures.
    async fn run<T, R>(
        &self,
        ctx: &GenerationContext,
        build_prompt: impl Fn(&GenerationContext) -> String,
        convert: impl Fn(T) -> Result<R, String>,
    ) -> Result<R, GenerationError>
    where
        T: DeserializeOwned + JsonSchema,
    {
        let schema = response_schema::<T>();
        let mut ctx = ctx.clone();
        let mut last = GenerationError::Provider("no attempt made".into());
        for attempt in 1..=self.max_attempts {
            let call = LlmCall { preamble: self.prompts.system.clone(), prompt: build_prompt(&ctx), schema: schema.clone() };
            // Wait for a provider slot first; the per-call timeout starts once the call is sent.
            let _permit = match &self.limiter {
                Some(l) => Some(l.acquire().await.map_err(|_| GenerationError::Provider("shutting down".into()))?),
                None => None,
            };
            let response = match tokio::time::timeout(self.timeout, self.backend.complete(call)).await {
                Err(_) => Err(GenerationError::Timeout),
                Ok(r) => r,
            };
            drop(_permit);
            if let Some(m) = &self.meter {
                m.record_call(response.is_ok());
            }
            let outcome = response
                .and_then(|text| parse_response::<T>(&text))
                .and_then(|parsed| convert(parsed).map_err(GenerationError::InvalidResponse));
            if let (Some(m), Err(GenerationError::InvalidResponse(_))) = (&self.meter, &outcome) {
                m.record_invalid();
            }

            let more = attempt < self.max_attempts;
            match outcome {
                Ok(r) => return Ok(r),
                Err(GenerationError::InvalidResponse(msg)) => {
                    tracing::warn!(attempt, %msg, "invalid model response");
                    ctx.retry_feedback = Some(msg.clone());
                    last = GenerationError::InvalidResponse(msg);
                }
                Err(GenerationError::RateLimited { retry_after_secs: Some(s) }) if more && s <= 5 => {
                    tokio::time::sleep(Duration::from_secs(s)).await;
                    last = GenerationError::RateLimited { retry_after_secs: Some(s) };
                }
                Err(e @ GenerationError::Provider(_)) if more => last = e,
                Err(e) => return Err(e),
            }
        }
        Err(last)
    }
}

/// Validate a week plan: every requested slot has `days` distinct, standard dish names.
/// Variety (main-protein) rules are checked by the service, which knows the dataset.
fn valid_plan(plan: LlmWeekPlan, slots: &[(MealSlot, NutritionTargets)], days: usize) -> Result<Vec<(MealSlot, Vec<PlannedDish>)>, String> {
    let mut out = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for (slot, _) in slots {
        let Some(entry) = plan.slots.iter().find(|s| s.slot.trim().eq_ignore_ascii_case(slot.label())) else {
            return Err(format!("missing slot {}", slot.label()));
        };
        let dishes: Vec<PlannedDish> = entry
            .dishes
            .iter()
            .map(|d| PlannedDish {
                name: clean_name(&d.name),
                main_protein: Some(clean_name(&d.main_protein).to_lowercase()).filter(|p| !p.is_empty() && p != "none"),
            })
            .filter(|d| !d.name.is_empty())
            .collect();
        if dishes.len() < days {
            return Err(format!("{} needs {days} dishes, got {}", slot.label(), dishes.len()));
        }
        let dishes: Vec<PlannedDish> = dishes.into_iter().take(days).collect();
        for d in &dishes {
            check_dish_name(&d.name)?;
            if seen.iter().any(|s| s.eq_ignore_ascii_case(&d.name)) {
                return Err(format!("{} appears more than once; every dish in the week must be different", d.name));
            }
            seen.push(d.name.clone());
        }
        out.push((*slot, dishes));
    }
    Ok(out)
}

/// Keep recipes for the requested names, forcing the planner's names.
fn named_recipes(menu: LlmMenu, names: &[String]) -> Result<Vec<DraftRecipe>, String> {
    let by_index = menu.recipes.len() == names.len();
    let mut out = Vec::new();
    let mut problems = Vec::new();
    for (i, r) in menu.recipes.into_iter().enumerate() {
        let target = if by_index {
            Some(names[i].clone())
        } else {
            names.iter().find(|n| n.eq_ignore_ascii_case(r.name.trim())).cloned()
        };
        let Some(target) = target else { continue };
        let mut r = r;
        r.name = target;
        match r.into_draft() {
            Ok(d) => out.push(d),
            Err(e) => problems.push(e),
        }
    }
    if out.is_empty() {
        Err(if problems.is_empty() { "none of the requested dishes were returned".into() } else { problems.join("; ") })
    } else {
        Ok(out)
    }
}

fn valid_recipes(menu: LlmMenu, want: usize) -> Result<Vec<DraftRecipe>, String> {
    let mut ok = Vec::new();
    let mut problems = Vec::new();
    for r in menu.recipes {
        match r.into_draft() {
            Ok(d) if !ok.iter().any(|o: &DraftRecipe| o.name.eq_ignore_ascii_case(&d.name)) => ok.push(d),
            Ok(d) => problems.push(format!("duplicate recipe {}", d.name)),
            Err(e) => problems.push(e),
        }
    }
    ok.truncate(want);
    if ok.is_empty() {
        Err(if problems.is_empty() { "no recipes returned".into() } else { problems.join("; ") })
    } else {
        Ok(ok)
    }
}

#[async_trait]
impl<B: CompletionBackend> RecipeGenerator for LlmRecipeGenerator<B> {
    fn writes_named_dishes(&self) -> bool {
        true
    }

    fn source(&self) -> GenerationSource {
        GenerationSource {
            mode: GenerationMode::Live,
            provider: self.backend.vendor().to_string(),
            model: self.backend.model().to_string(),
            prompt_version: Some(self.prompts.version.clone()),
        }
    }

    async fn generate_menu(&self, ctx: &GenerationContext, count: usize) -> Result<Vec<DraftRecipe>, GenerationError> {
        self.run(ctx, |c| menu_prompt(c, count), |m: LlmMenu| valid_recipes(m, count)).await
    }

    async fn regenerate_recipe(&self, ctx: &GenerationContext) -> Result<DraftRecipe, GenerationError> {
        self.run(ctx, single_recipe_prompt, |m: LlmMenu| valid_recipes(m, 1).map(|mut v| v.remove(0))).await
    }

    async fn plan_week(
        &self,
        ctx: &GenerationContext,
        slots: &[(MealSlot, NutritionTargets)],
        days: usize,
        max_per_week: usize,
    ) -> Result<Option<Vec<(MealSlot, Vec<PlannedDish>)>>, GenerationError> {
        let prompts = self.prompts.clone();
        self.run(ctx, |c| week_plan_prompt(c, slots, days, &prompts, max_per_week), |p: LlmWeekPlan| valid_plan(p, slots, days))
            .await
            .map(Some)
    }

    async fn write_named(&self, ctx: &GenerationContext, names: &[String]) -> Result<Vec<DraftRecipe>, GenerationError> {
        self.run(ctx, |c| named_recipes_prompt(c, names), |m: LlmMenu| named_recipes(m, names)).await
    }

    async fn suggest_substitutions(
        &self,
        ctx: &GenerationContext,
        recipe: &Recipe,
        ingredient: &str,
    ) -> Result<Vec<DraftSubstitute>, GenerationError> {
        self.run(
            ctx,
            |c| substitution_prompt(c, recipe, ingredient),
            |s: LlmSubstitutes| Ok(s.options.into_iter().filter_map(|o| o.into_draft()).take(4).collect()),
        )
        .await
    }
}
