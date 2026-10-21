//! LLM-backed [`RecipeGenerator`] built on Rig.
//!
//! The generator talks to a [`CompletionBackend`]; [`RigBackend`] is the only
//! code that touches Rig types. Tests substitute a scripted backend to cover
//! parsing, retries and error mapping without network access.

use std::time::Duration;

use async_trait::async_trait;
use rig_core::completion::CompletionRequest;
use rig_core::operation::Completion;
use rig_core::structured_output::{prompted_augmentation, AUGMENTATION_SEPARATOR};
use rig_core::{DynModel, ErrorKind, ProviderError};
use schemars::JsonSchema;
use serde::de::DeserializeOwned;

use super::prompts::{menu_prompt, single_recipe_prompt, substitution_prompt, SYSTEM_PREAMBLE};
use super::providers::ProviderProfile;
use super::schema::{parse_response, response_schema, LlmMenu, LlmSubstitutes};
use super::{DraftRecipe, DraftSubstitute, GenerationContext, GenerationError, RecipeGenerator};
use crate::recipes::model::{GenerationMode, GenerationSource, Recipe};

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
}

impl RigBackend {
    pub fn new(model: DynModel<Completion>, model_id: impl Into<String>, profile: ProviderProfile) -> Self {
        Self { model, model_id: model_id.into(), profile }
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
}

impl<B: CompletionBackend> LlmRecipeGenerator<B> {
    pub fn new(backend: B, timeout: Duration, max_attempts: u32) -> Self {
        Self { backend, timeout, max_attempts: max_attempts.max(1) }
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
            let call = LlmCall { preamble: SYSTEM_PREAMBLE.to_string(), prompt: build_prompt(&ctx), schema: schema.clone() };
            let outcome = match tokio::time::timeout(self.timeout, self.backend.complete(call)).await {
                Err(_) => Err(GenerationError::Timeout),
                Ok(r) => r,
            }
            .and_then(|text| parse_response::<T>(&text))
            .and_then(|parsed| convert(parsed).map_err(GenerationError::InvalidResponse));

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
    fn source(&self) -> GenerationSource {
        GenerationSource {
            mode: GenerationMode::Live,
            provider: self.backend.vendor().to_string(),
            model: self.backend.model().to_string(),
        }
    }

    async fn generate_menu(&self, ctx: &GenerationContext, count: usize) -> Result<Vec<DraftRecipe>, GenerationError> {
        self.run(ctx, |c| menu_prompt(c, count), |m: LlmMenu| valid_recipes(m, count)).await
    }

    async fn regenerate_recipe(&self, ctx: &GenerationContext) -> Result<DraftRecipe, GenerationError> {
        self.run(ctx, single_recipe_prompt, |m: LlmMenu| valid_recipes(m, 1).map(|mut v| v.remove(0))).await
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
