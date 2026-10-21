//! Provider selection and generator construction from environment variables.
//!
//! `MENUGOBLIN_MODEL` uses Rig's provider reference syntax `vendor[/format]:model`
//! (e.g. `openai:gpt-5.4-mini`, `anthropic:claude-sonnet-5-5`, `gemini:gemini-3.8-flash`).
//! Rig reads the matching credential variable (`OPENAI_API_KEY`, ...). Switching
//! provider is a configuration change; no business logic depends on it.

use std::sync::Arc;
use std::time::Duration;

use rig_core::providers::registry::ProviderRef;

use super::demo::DemoGenerator;
use super::providers::ProviderProfile;
use super::rig_generator::{LlmRecipeGenerator, RigBackend};
use super::RecipeGenerator;
use crate::nutrition::NutritionSource;

pub const DEFAULT_MODEL: &str = "openai:gpt-5.4-mini";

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
}

fn env_dual(new_name: &str, old_name: &str, default: &str) -> String {
    std::env::var(new_name)
        .ok()
        .filter(|v| !v.trim().is_empty())
        .or_else(|| std::env::var(old_name).ok().filter(|v| !v.trim().is_empty()))
        .unwrap_or_else(|| default.to_string())
}

impl AiSettings {
    pub fn from_env() -> Result<Self, ConfigError> {
        let mode = match env_dual("BITEWISE_MODE", "MENUGOBLIN_MODE", "auto").to_ascii_lowercase().as_str() {
            "auto" => ModeSetting::Auto,
            "live" => ModeSetting::Live,
            "demo" => ModeSetting::Demo,
            other => return Err(ConfigError::Mode(other.into())),
        };
        let num = |new_name: &'static str, old_name: &'static str, default: &str| -> Result<u64, ConfigError> {
            let v = env_dual(new_name, old_name, default);
            v.parse::<u64>().ok().filter(|n| *n > 0).ok_or(ConfigError::Number { name: new_name, value: v })
        };
        Ok(Self {
            mode,
            model_ref: env_dual("BITEWISE_MODEL", "MENUGOBLIN_MODEL", DEFAULT_MODEL),
            timeout: Duration::from_secs(num("BITEWISE_LLM_TIMEOUT_SECS", "MENUGOBLIN_LLM_TIMEOUT_SECS", "90")?),
            max_attempts: num("BITEWISE_LLM_MAX_ATTEMPTS", "MENUGOBLIN_LLM_MAX_ATTEMPTS", "2")? as u32,
        })
    }
}

pub struct BuiltGenerator {
    pub generator: Arc<dyn RecipeGenerator>,
    /// Why demo mode is active, when it is.
    pub demo_reason: Option<String>,
}

pub fn build_generator(settings: &AiSettings, db: Arc<dyn NutritionSource>) -> Result<BuiltGenerator, ConfigError> {
    let demo = |reason: String| BuiltGenerator { generator: Arc::new(DemoGenerator::new(db.clone())), demo_reason: Some(reason) };
    if settings.mode == ModeSetting::Demo {
        return Ok(demo("demo mode active".into()));
    }

    let reference = ProviderRef::parse(&settings.model_ref)
        .map_err(|e| ConfigError::Model { reference: settings.model_ref.clone(), reason: e.to_string() })?;
    let vendor = reference.id().map(|id| id.vendor()).unwrap_or("custom");
    let key_var = reference.id().and_then(|id| id.api_key_env());

    match reference.completion_model() {
        Ok(model) => {
            let backend = RigBackend::new(model, reference.model(), ProviderProfile::for_vendor(vendor));
            Ok(BuiltGenerator {
                generator: Arc::new(LlmRecipeGenerator::new(backend, settings.timeout, settings.max_attempts)),
                demo_reason: None,
            })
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
