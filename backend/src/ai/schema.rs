//! Structured-output wire types for model responses, JSON extraction, and
//! normalization into the application's draft types.
//!
//! Parsing is deliberately tolerant of provider differences (code fences,
//! numeric strings, unit spellings) and strict about content (step counts,
//! positive quantities, recognized units).

use schemars::JsonSchema;
use serde::de::{self, DeserializeOwned, Deserializer};
use serde::Deserialize;

use super::{DraftIngredient, DraftRecipe, DraftSubstitute, GenerationError};
use crate::nutrition::Unit;
use crate::recipes::model::SubstitutionHint;

#[derive(Debug, Deserialize, JsonSchema)]
#[schemars(title = "menu")]
pub struct LlmMenu {
    pub recipes: Vec<LlmRecipe>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[schemars(title = "recipe")]
pub struct LlmRecipe {
    /// The dish's standard, widely used name, e.g. "Paneer Bhurji". Never an invented or descriptive title.
    pub name: String,
    /// One short sentence.
    pub description: String,
    pub cuisine: String,
    #[serde(deserialize_with = "lenient_u32")]
    pub servings: u32,
    #[serde(deserialize_with = "lenient_u32")]
    pub prep_minutes: u32,
    #[serde(deserialize_with = "lenient_u32")]
    pub cook_minutes: u32,
    /// Quantities are for ALL servings combined.
    pub ingredients: Vec<LlmIngredient>,
    /// Three to five concise steps.
    pub steps: Vec<String>,
    /// One or two short points on how it matches the person's preferences.
    pub why_it_fits: Vec<String>,
    /// At most two.
    pub substitutions: Vec<LlmSubstitution>,
    #[serde(deserialize_with = "lenient_f64")]
    pub estimated_calories_per_serving: f64,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct LlmIngredient {
    pub name: String,
    #[serde(deserialize_with = "lenient_f64")]
    pub quantity: f64,
    #[serde(deserialize_with = "lenient_unit")]
    #[schemars(with = "Unit")]
    pub unit: Unit,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct LlmSubstitution {
    pub ingredient: String,
    pub alternative: String,
    pub note: String,
}

/// Week planner output: dish names only, per meal slot, in day order.
#[derive(Debug, Deserialize, JsonSchema)]
#[schemars(title = "week_plan")]
pub struct LlmWeekPlan {
    pub slots: Vec<LlmSlotDishes>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct LlmSlotDishes {
    /// One of the selected meal slots, e.g. "Lunch".
    pub slot: String,
    /// One dish per day, Monday first.
    pub dishes: Vec<LlmPlannedDish>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct LlmPlannedDish {
    /// The dish's standard common name.
    pub name: String,
    /// The single ingredient giving most of the dish's protein, e.g. "paneer", or "none".
    pub main_protein: String,
}

/// Longest acceptable dish name. Real dish names are short ("Rajma Chawal",
/// "Spinach and Mushroom Omelette"); longer ones are invented titles.
pub const MAX_NAME_WORDS: usize = 6;

/// Reject names that read as invented menu titles rather than a dish's standard name.
pub fn check_dish_name(name: &str) -> Result<(), String> {
    let words = name.split_whitespace().count();
    if words == 0 {
        return Err("dish name is empty".into());
    }
    if words > MAX_NAME_WORDS || name.contains(':') || name.contains('!') {
        return Err(format!(
            "\"{name}\" is not a standard dish name. Use the dish's common name as cooks use it, e.g. \"Paneer Bhurji\" or \"Dal Tadka\""
        ));
    }
    Ok(())
}

pub fn clean_name(s: &str) -> String {
    clean(s, 80)
}

#[derive(Debug, Deserialize, JsonSchema)]
#[schemars(title = "substitutes")]
pub struct LlmSubstitutes {
    pub options: Vec<LlmSubstituteOption>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct LlmSubstituteOption {
    pub name: String,
    #[serde(deserialize_with = "lenient_f64")]
    pub quantity: f64,
    #[serde(deserialize_with = "lenient_unit")]
    #[schemars(with = "Unit")]
    pub unit: Unit,
    pub reason: String,
}

// ---------- lenient field parsing ----------

#[derive(Deserialize)]
#[serde(untagged)]
enum NumOrString {
    Num(f64),
    Str(String),
}

fn parse_number(s: &str) -> Option<f64> {
    let s = s.trim();
    if let Some((a, b)) = s.split_once('/') {
        let (a, b) = (a.trim().parse::<f64>().ok()?, b.trim().parse::<f64>().ok()?);
        return (b != 0.0).then_some(a / b);
    }
    s.parse::<f64>().ok()
}

fn lenient_f64<'de, D: Deserializer<'de>>(d: D) -> Result<f64, D::Error> {
    match NumOrString::deserialize(d)? {
        NumOrString::Num(n) => Ok(n),
        NumOrString::Str(s) => parse_number(&s).ok_or_else(|| de::Error::custom(format!("not a number: {s}"))),
    }
}

fn lenient_u32<'de, D: Deserializer<'de>>(d: D) -> Result<u32, D::Error> {
    let v = lenient_f64(d)?;
    if v.is_finite() && v >= 0.0 && v <= u32::MAX as f64 {
        Ok(v.round() as u32)
    } else {
        Err(de::Error::custom("expected a non-negative integer"))
    }
}

fn lenient_unit<'de, D: Deserializer<'de>>(d: D) -> Result<Unit, D::Error> {
    let s = String::deserialize(d)?;
    Unit::parse(&s).ok_or_else(|| de::Error::custom(format!("unsupported unit: {s}")))
}

// ---------- schema + extraction ----------

/// JSON Schema for a response type, with keywords some providers reject
/// (`format`, `$schema`) removed.
pub fn response_schema<T: JsonSchema>() -> schemars::Schema {
    let mut schema = schemars::schema_for!(T);
    let mut value = schema.to_value();
    strip_keywords(&mut value);
    schema = schemars::Schema::try_from(value).expect("schema stays an object");
    schema
}

fn strip_keywords(v: &mut serde_json::Value) {
    match v {
        serde_json::Value::Object(map) => {
            map.remove("format");
            map.remove("$schema");
            for (_, child) in map.iter_mut() {
                strip_keywords(child);
            }
        }
        serde_json::Value::Array(items) => items.iter_mut().for_each(strip_keywords),
        _ => {}
    }
}

/// Extract the JSON object from model text: handles code fences and leading prose.
pub fn extract_json(text: &str) -> Option<&str> {
    let start = text.find('{')?;
    let end = text.rfind('}')?;
    (end > start).then(|| &text[start..=end])
}

pub fn parse_response<T: DeserializeOwned>(text: &str) -> Result<T, GenerationError> {
    let json = extract_json(text).ok_or_else(|| GenerationError::InvalidResponse("no JSON object in response".into()))?;
    serde_json::from_str(json).map_err(|e| GenerationError::InvalidResponse(format!("response did not match schema: {e}")))
}

// ---------- normalization ----------

fn clean(s: &str, max: usize) -> String {
    let t: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
    t.chars().take(max).collect()
}

impl LlmRecipe {
    pub fn into_draft(self) -> Result<DraftRecipe, String> {
        let name = clean(&self.name, 80);
        check_dish_name(&name)?;
        if !(1..=8).contains(&self.servings) {
            return Err(format!("{name}: servings {} out of range", self.servings));
        }
        if self.prep_minutes > 240 || self.cook_minutes > 240 {
            return Err(format!("{name}: implausible times"));
        }
        if !(2..=25).contains(&self.ingredients.len()) {
            return Err(format!("{name}: needs 2–25 ingredients"));
        }
        let mut ingredients = Vec::with_capacity(self.ingredients.len());
        for i in self.ingredients {
            let iname = clean(&i.name, 60).to_lowercase();
            if iname.is_empty() {
                return Err(format!("{name}: empty ingredient name"));
            }
            if !i.quantity.is_finite() || i.quantity <= 0.0 || i.quantity > 5000.0 {
                return Err(format!("{name}: invalid quantity for {iname}"));
            }
            ingredients.push(DraftIngredient { name: iname, quantity: i.quantity, unit: i.unit });
        }
        let mut steps: Vec<String> = self.steps.iter().map(|s| clean(s, 400)).filter(|s| !s.is_empty()).collect();
        if steps.len() < 3 {
            return Err(format!("{name}: needs at least 3 steps"));
        }
        if steps.len() > 5 {
            // Keep the 3–5 step contract without dropping instructions.
            let tail = steps.split_off(4).join(" ");
            steps.push(tail);
        }
        Ok(DraftRecipe {
            name,
            traditional_name: None,
            description: clean(&self.description, 240),
            cuisine: clean(&self.cuisine, 40),
            servings: self.servings,
            prep_minutes: self.prep_minutes,
            cook_minutes: self.cook_minutes,
            ingredients,
            steps,
            match_reasons: self.why_it_fits.iter().map(|s| clean(s, 200)).filter(|s| !s.is_empty()).take(3).collect(),
            substitutions: self
                .substitutions
                .into_iter()
                .take(3)
                .map(|s| SubstitutionHint {
                    ingredient: clean(&s.ingredient, 60).to_lowercase(),
                    alternative: clean(&s.alternative, 60).to_lowercase(),
                    note: clean(&s.note, 160),
                })
                .filter(|s| !s.ingredient.is_empty() && !s.alternative.is_empty())
                .collect(),
            model_calories_per_serving: Some(self.estimated_calories_per_serving)
                .filter(|c| c.is_finite() && *c > 0.0),
        })
    }
}

impl LlmSubstituteOption {
    pub fn into_draft(self) -> Option<DraftSubstitute> {
        let name = clean(&self.name, 60).to_lowercase();
        (!name.is_empty() && self.quantity.is_finite() && self.quantity > 0.0).then(|| DraftSubstitute {
            name,
            quantity: self.quantity,
            unit: self.unit,
            reason: clean(&self.reason, 160),
        })
    }
}
