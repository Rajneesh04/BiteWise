//! Provider selection and generator construction from environment variables.
//!
//! `BITEWISE_MODEL` uses Rig's provider reference syntax `vendor[/format]:model`
//! (e.g. `openai:gpt-5.4-mini`, `anthropic:claude-sonnet-5-5`, `gemini:gemini-3.8-flash`).
//! Rig reads the matching credential variable (`OPENAI_API_KEY`, ...). Switching
//! provider is a configuration change; no business logic depends on it.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use rig_core::providers::registry::ProviderRef;

use super::demo::DemoGenerator;
use super::prompt_set::{PromptError, PromptSet, DEFAULT_PROMPT_VERSION};
use super::providers::ProviderProfile;
use super::rig_generator::{LlmRecipeGenerator, RigBackend};
use super::usage::UsageMeter;
use super::RecipeGenerator;
use crate::nutrition::NutritionSource;

pub const DEFAULT_MODEL: &str = "anthropic:claude-haiku-5-5";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModeSetting {
    /// Live if the provider's credential is present, otherwise demo.
    Auto,
    Live,
    Demo,
}

#[derive(Debug, Clone)]
pub struct AiSettings {
    pub mode: ModeSetting,
    pub model_ref: String,
    pub timeout: Duration,
    pub max_attempts: u32,
    /// Prompt version (`BITEWISE_PROMPT_VERSION`), e.g. `v3`.
    pub prompt_version: String,
    /// Optional directory of prompt files (`BITEWISE_PROMPTS_DIR`).
    pub prompts_dir: Option<PathBuf>,
    /// Concurrent provider calls across all requests (`BITEWISE_MAX_INFLIGHT_LLM`, 0 = no cap).
    pub max_inflight: usize,
}

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("invalid mode `{0}`: expected auto, live or demo")]
    Mode(String),
    #[error("invalid {name}: {value}")]
    Number { name: &'static str, value: String },
    #[error("invalid model reference `{reference}`: {reason}")]
    Model { reference: String, reason: String },
    #[error("live mode requested but the provider could not be initialized: {0}")]
    Credentials(String),
    #[error(transparent)]
    Prompt(#[from] PromptError),
}

pub(crate) fn env_or(name: &str, default: &str) -> String {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty()).unwrap_or_else(|| default.to_string())
}

impl AiSettings {
    pub fn from_env() -> Result<Self, ConfigError> {
        let mode = match env_or("BITEWISE_MODE", "auto").to_ascii_lowercase().as_str() {
            "auto" => ModeSetting::Auto,
            "live" => ModeSetting::Live,
            "demo" => ModeSetting::Demo,
            other => return Err(ConfigError::Mode(other.into())),
        };
        let num = |name: &'static str, default: &str| -> Result<u64, ConfigError> {
            let v = env_or(name, default);
            v.parse::<u64>().ok().filter(|n| *n > 0).ok_or(ConfigError::Number { name, value: v })
        };
        Ok(Self {
            mode,
            model_ref: env_or("BITEWISE_MODEL", DEFAULT_MODEL),
            timeout: Duration::from_secs(num("BITEWISE_LLM_TIMEOUT_SECS", "90")?),
            max_attempts: num("BITEWISE_LLM_MAX_ATTEMPTS", "2")? as u32,
            prompt_version: env_or("BITEWISE_PROMPT_VERSION", DEFAULT_PROMPT_VERSION),
            prompts_dir: std::env::var("BITEWISE_PROMPTS_DIR").ok().filter(|v| !v.trim().is_empty()).map(PathBuf::from),
            max_inflight: {
                let v = env_or("BITEWISE_MAX_INFLIGHT_LLM", "16");
                v.parse::<usize>().map_err(|_| ConfigError::Number { name: "BITEWISE_MAX_INFLIGHT_LLM", value: v })?
            },
        })
    }
}

pub struct BuiltGenerator {
    pub generator: Arc<dyn RecipeGenerator>,
    /// Why demo mode is active, when it is.
    pub demo_reason: Option<String>,
    /// Calls and provider-reported tokens (live mode only).
    pub usage: Option<Arc<UsageMeter>>,
}

/// A bare Rig backend for `model_ref` (used by the eval judge).
pub fn build_backend(model_ref: &str) -> Result<RigBackend, ConfigError> {
    let reference = ProviderRef::parse(model_ref).map_err(|e| ConfigError::Model { reference: model_ref.to_string(), reason: e.to_string() })?;
    let vendor = reference.id().map(|id| id.vendor()).unwrap_or("custom");
    let model = reference.completion_model().map_err(|e| ConfigError::Credentials(e.to_string()))?;
    Ok(RigBackend::new(model, reference.model(), ProviderProfile::for_vendor(vendor)))
}

pub fn build_generator(settings: &AiSettings, db: Arc<dyn NutritionSource>) -> Result<BuiltGenerator, ConfigError> {
    let demo = |reason: String| BuiltGenerator { generator: Arc::new(DemoGenerator::new(db.clone())), demo_reason: Some(reason), usage: None };
    if settings.mode == ModeSetting::Demo {
        return Ok(demo("demo mode active".into()));
    }

    let reference =
        ProviderRef::parse(&settings.model_ref).map_err(|e| ConfigError::Model { reference: settings.model_ref.clone(), reason: e.to_string() })?;
    let vendor = reference.id().map(|id| id.vendor()).unwrap_or("custom");
    let key_var = reference.id().and_then(|id| id.api_key_env());

    match reference.completion_model() {
        Ok(model) => {
            let prompts = PromptSet::load(&settings.prompt_version, settings.prompts_dir.as_deref())?;
            let meter = Arc::new(UsageMeter::default());
            let backend = RigBackend::new(model, reference.model(), ProviderProfile::for_vendor(vendor)).with_meter(meter.clone());
            let generator = LlmRecipeGenerator::new(backend, settings.timeout, settings.max_attempts)
                .with_prompts(prompts)
                .with_meter(meter.clone())
                .with_max_inflight(settings.max_inflight);
            Ok(BuiltGenerator { generator: Arc::new(generator), demo_reason: None, usage: Some(meter) })
        }
        Err(e) => {
            let reason = match key_var {
                Some(var) => format!("{var} is not set ({e})"),
                None => e.to_string(),
            };
            if settings.mode == ModeSetting::Live {
                Err(ConfigError::Credentials(reason))
            } else {
                Ok(demo(reason))
            }
        }
    }
}
