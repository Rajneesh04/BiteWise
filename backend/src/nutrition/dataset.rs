//! Ingredient nutrition records and lookup.
//!
//! The dataset is plain JSON (`backend/data/ingredients.json`) behind the
//! [`NutritionSource`] trait, so it can be replaced or supplemented by an
//! external nutrition database without touching recipe logic.

use std::collections::HashMap;
use std::ops::{Add, AddAssign};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

const BUILTIN_DATASET: &str = include_str!("../../data/ingredients.json");

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct Macros {
    pub calories: f64,
    pub protein_g: f64,
    pub carbs_g: f64,
    pub fat_g: f64,
}

impl Macros {
    pub const ZERO: Macros = Macros { calories: 0.0, protein_g: 0.0, carbs_g: 0.0, fat_g: 0.0 };

    pub fn scale(self, factor: f64) -> Macros {
        Macros {
            calories: self.calories * factor,
            protein_g: self.protein_g * factor,
            carbs_g: self.carbs_g * factor,
            fat_g: self.fat_g * factor,
        }
    }

    /// Calories rounded to whole kcal, macros to 0.1 g.
    pub fn rounded(self) -> Macros {
        let r1 = |v: f64| (v * 10.0).round() / 10.0;
        Macros {
            calories: self.calories.round(),
            protein_g: r1(self.protein_g),
            carbs_g: r1(self.carbs_g),
            fat_g: r1(self.fat_g),
        }
    }

    /// Energy implied by the macros using Atwater factors (4/4/9 kcal per g).
    pub fn atwater_calories(self) -> f64 {
        self.protein_g * 4.0 + self.carbs_g * 4.0 + self.fat_g * 9.0
    }
}

impl Add for Macros {
    type Output = Macros;
    fn add(self, o: Macros) -> Macros {
        Macros {
            calories: self.calories + o.calories,
            protein_g: self.protein_g + o.protein_g,
            carbs_g: self.carbs_g + o.carbs_g,
            fat_g: self.fat_g + o.fat_g,
        }
    }
}

impl AddAssign for Macros {
    fn add_assign(&mut self, o: Macros) {
        *self = *self + o;
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum DietClass {
    Vegan,
    Vegetarian,
    Omnivore,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Allergen {
    Dairy,
    Gluten,
    Peanut,
    TreeNut,
    Soy,
    Egg,
    Sesame,
    Fish,
    Shellfish,
    Mustard,
    Coconut,
}

impl Allergen {
    pub fn label(self) -> &'static str {
        match self {
            Allergen::Dairy => "dairy",
            Allergen::Gluten => "gluten",
            Allergen::Peanut => "peanut",
            Allergen::TreeNut => "tree nuts",
            Allergen::Soy => "soy",
            Allergen::Egg => "egg",
            Allergen::Sesame => "sesame",
            Allergen::Fish => "fish",
            Allergen::Shellfish => "shellfish",
            Allergen::Mustard => "mustard",
            Allergen::Coconut => "coconut",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Category {
    Grain,
    Legume,
    Protein,
    Dairy,
    Fat,
    Vegetable,
    Aromatic,
    Fruit,
    Herb,
    Nut,
    Seed,
    Condiment,
    Spice,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IngredientRecord {
    pub name: String,
    #[serde(default)]
    pub aliases: Vec<String>,
    pub category: Category,
    pub diet: DietClass,
    #[serde(default)]
    pub allergens: Vec<Allergen>,
    /// Macros per 100 g of the stated `state` (raw, dry, cooked...).
    pub per_100g: Macros,
    #[serde(default)]
    pub density_g_per_ml: Option<f64>,
    #[serde(default)]
    pub grams_per_piece: Option<f64>,
    #[serde(default)]
    pub state: Option<String>,
    /// Where the values come from (database, food id, any approximation).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

impl IngredientRecord {
    pub fn macros_for_grams(&self, grams: f64) -> Macros {
        self.per_100g.scale(grams / 100.0)
    }

    /// Salt, oils, water and dry spices: assumed in most kitchens.
    pub fn is_pantry_staple(&self) -> bool {
        matches!(self.category, Category::Spice)
            || matches!(self.name.as_str(), "salt" | "water" | "vegetable oil" | "olive oil" | "sugar")
    }

    pub fn allows_diet(&self, diet: DietClass) -> bool {
        // Vegan ⊂ vegetarian ⊂ omnivore: an ingredient fits if its class is no
        // less restrictive than the requested diet.
        self.diet <= diet
    }
}

/// Anything that can resolve an ingredient name to a nutrition record.
pub trait NutritionSource: Send + Sync {
    fn lookup(&self, name: &str) -> Option<&IngredientRecord>;
    fn records(&self) -> &[IngredientRecord];
}

#[derive(Debug, thiserror::Error)]
pub enum DatasetError {
    #[error("invalid nutrition dataset: {0}")]
    Parse(#[from] serde_json::Error),
    #[error("invalid record {name}: {reason}")]
    Invalid { name: String, reason: String },
}

#[derive(Deserialize)]
struct DatasetFile {
    ingredients: Vec<IngredientRecord>,
}

pub struct StaticNutritionDb {
    records: Vec<IngredientRecord>,
    index: HashMap<String, usize>,
}

impl StaticNutritionDb {
    pub fn builtin() -> Self {
        Self::from_json(BUILTIN_DATASET).expect("built-in nutrition dataset is valid")
    }

    pub fn from_json(json: &str) -> Result<Self, DatasetError> {
        let file: DatasetFile = serde_json::from_str(json)?;
        Self::from_records(file.ingredients)
    }

    pub fn from_records(records: Vec<IngredientRecord>) -> Result<Self, DatasetError> {
        let mut index = HashMap::new();
        for (i, r) in records.iter().enumerate() {
            let m = r.per_100g;
            let bad = |reason: &str| DatasetError::Invalid { name: r.name.clone(), reason: reason.into() };
            if [m.calories, m.protein_g, m.carbs_g, m.fat_g].iter().any(|v| !v.is_finite() || *v < 0.0) {
                return Err(bad("macros must be finite and non-negative"));
            }
            if m.protein_g + m.carbs_g + m.fat_g > 100.5 {
                return Err(bad("macros exceed 100 g per 100 g"));
            }
            if r.density_g_per_ml.is_some_and(|d| d <= 0.0) || r.grams_per_piece.is_some_and(|g| g <= 0.0) {
                return Err(bad("conversion factors must be positive"));
            }
            for key in std::iter::once(&r.name).chain(r.aliases.iter()) {
                index.entry(normalize_name(key)).or_insert(i);
            }
        }
        Ok(Self { records, index })
    }

    fn find(&self, key: &str) -> Option<&IngredientRecord> {
        self.index.get(key).map(|&i| &self.records[i])
    }
}

impl NutritionSource for StaticNutritionDb {
    fn lookup(&self, name: &str) -> Option<&IngredientRecord> {
        let key = normalize_name(name);
        if key.is_empty() {
            return None;
        }
        if let Some(r) = self.find(&key) {
            return Some(r);
        }
        let singular = singularize_phrase(&key);
        if let Some(r) = self.find(&singular) {
            return Some(r);
        }
        let stripped = strip_descriptors(&key);
        if stripped != key && !stripped.is_empty()
            && let Some(r) = self.find(&stripped).or_else(|| self.find(&singularize_phrase(&stripped))) {
                // "cooked rice" must not silently use the raw-rice record: the
                // macros per 100 g differ several-fold. Report it as unknown instead.
                let wants_cooked = key.split(' ').any(|w| matches!(w, "cooked" | "boiled" | "steamed"));
                let record_uncooked = r.state.as_deref().is_some_and(|s| s.contains("raw") || s.contains("dry"));
                if wants_cooked && record_uncooked {
                    return None;
                }
                // Likewise "dried chickpeas" must not use a cooked/canned record.
                let wants_dry = key.split(' ').any(|w| matches!(w, "dried" | "dry"));
                let record_cooked = r.state.as_deref().is_some_and(|s| s.contains("cooked") || s.contains("canned"));
                if wants_dry && record_cooked && r.category == Category::Legume {
                    return None;
                }
                return Some(r);
            }
        None
    }

    fn records(&self) -> &[IngredientRecord] {
        &self.records
    }
}

/// Lowercase, drop parentheticals and punctuation, collapse whitespace.
pub fn normalize_name(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut depth = 0u32;
    for ch in raw.chars() {
        match ch {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            _ if depth > 0 => {}
            c if c.is_alphanumeric() => out.extend(c.to_lowercase()),
            '-' | '_' | '/' | ' ' | '\t' => out.push(' '),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn singularize(word: &str) -> String {
    if word.len() > 4 && word.ends_with("ies") {
        format!("{}y", &word[..word.len() - 3])
    } else if word.len() > 4 && (word.ends_with("oes") || word.ends_with("shes") || word.ends_with("ches")) {
        word[..word.len() - 2].to_string()
    } else if word.len() > 3 && word.ends_with('s') && !word.ends_with("ss") {
        word[..word.len() - 1].to_string()
    } else {
        word.to_string()
    }
}

fn singularize_phrase(phrase: &str) -> String {
    phrase.split(' ').map(singularize).collect::<Vec<_>>().join(" ")
}

const DESCRIPTORS: &[&str] = &[
    "fresh", "freshly", "chopped", "diced", "sliced", "minced", "grated", "shredded", "cubed", "large",
    "small", "medium", "ripe", "organic", "frozen", "boiled", "cooked", "raw", "dried", "dry", "finely",
    "roughly", "crushed", "ground", "whole", "baby", "peeled", "low", "fat", "lowfat", "full", "plain",
    "unsalted", "salted", "of", "a", "handful", "skinless", "boneless", "extra", "virgin", "canned",
    "drained", "rinsed", "homemade", "store", "bought", "toasted", "roasted",
];

fn strip_descriptors(phrase: &str) -> String {
    phrase
        .split(' ')
        .filter(|w| !DESCRIPTORS.contains(w))
        .collect::<Vec<_>>()
        .join(" ")
}
