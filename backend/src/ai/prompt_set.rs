//! Versioned prompt text. Built-in versions are compiled in from
//! `backend/prompts/<version>/`; `BITEWISE_PROMPTS_DIR` points at a directory
//! with the same layout to iterate on prompts without recompiling.
//!
//! Files per version:
//! - `system.md`  the system preamble for every call
//! - `planner.md` the week planner's instructions, with `{{days}}`,
//!   `{{variation}}` and `{{max_per_week}}` placeholders
//!
//! Data blocks (preferences, meal plan, known ingredients) stay in code so a
//! prompt edit can't break the data contract.

use std::path::Path;

pub const DEFAULT_PROMPT_VERSION: &str = "v3";

const BUILTIN: &[(&str, &str, &str)] = &[
    ("v2", include_str!("../../prompts/v2/system.md"), include_str!("../../prompts/v2/planner.md")),
    ("v3", include_str!("../../prompts/v3/system.md"), include_str!("../../prompts/v3/planner.md")),
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PromptSet {
    pub version: String,
    pub system: String,
    pub planner: String,
}

#[derive(Debug, thiserror::Error)]
pub enum PromptError {
    #[error("unknown prompt version `{0}` (built in: v2, v3; or set BITEWISE_PROMPTS_DIR)")]
    Unknown(String),
    #[error("could not read {path}: {reason}")]
    Read { path: String, reason: String },
    #[error("{file} has unknown placeholder(s): {found}")]
    Placeholder { file: String, found: String },
}

const PLANNER_PLACEHOLDERS: &[&str] = &["{{days}}", "{{variation}}", "{{max_per_week}}"];

impl PromptSet {
    pub fn builtin(version: &str) -> Option<Self> {
        BUILTIN.iter().find(|(v, _, _)| *v == version).map(|(v, s, p)| Self {
            version: v.to_string(),
            system: s.trim().to_string(),
            planner: p.trim().to_string(),
        })
    }

    /// Load `version`, from `dir/<version>/` when a directory is given (files
    /// missing there fall back to the built-in text of the same version).
    pub fn load(version: &str, dir: Option<&Path>) -> Result<Self, PromptError> {
        let builtin = Self::builtin(version);
        let Some(dir) = dir else {
            return builtin.ok_or_else(|| PromptError::Unknown(version.into()));
        };
        let read = |file: &str, fallback: Option<&String>| -> Result<String, PromptError> {
            let path = dir.join(version).join(file);
            match std::fs::read_to_string(&path) {
                Ok(s) => Ok(s.trim().to_string()),
                Err(_) if fallback.is_some() => Ok(fallback.cloned().unwrap_or_default()),
                Err(e) => Err(PromptError::Read { path: path.display().to_string(), reason: e.to_string() }),
            }
        };
        let set = Self {
            version: version.to_string(),
            system: read("system.md", builtin.as_ref().map(|b| &b.system))?,
            planner: read("planner.md", builtin.as_ref().map(|b| &b.planner))?,
        };
        set.check()?;
        Ok(set)
    }

    fn check(&self) -> Result<(), PromptError> {
        let mut rest = self.planner.clone();
        for p in PLANNER_PLACEHOLDERS {
            rest = rest.replace(p, "");
        }
        if let Some(i) = rest.find("{{") {
            let found: String = rest[i..].chars().take(30).collect();
            return Err(PromptError::Placeholder { file: "planner.md".into(), found });
        }
        Ok(())
    }

    pub fn render_planner(&self, days: usize, variation: u64, max_per_week: usize) -> String {
        self.planner
            .replace("{{days}}", &days.to_string())
            .replace("{{variation}}", &variation.to_string())
            .replace("{{max_per_week}}", &max_per_week.to_string())
    }
}

impl Default for PromptSet {
    fn default() -> Self {
        Self::builtin(DEFAULT_PROMPT_VERSION).expect("default prompt version is built in")
    }
}
