//! Allergen, exclusion and diet checks. Allergies are strict exclusions: any
//! match rejects the ingredient. Unmatched ingredients make the result uncertain
//! rather than "safe".

use crate::nutrition::dataset::{normalize_name, singularize};
use crate::nutrition::{Allergen, DietClass, NutritionSource};
use crate::recipes::model::{AllergenStatus, SafetyReport};

#[derive(Debug, Clone, PartialEq)]
pub struct ExclusionTerm {
    pub raw: String,
    tokens: Vec<String>,
    pub allergens: Vec<Allergen>,
    pub is_allergy: bool,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ExclusionSet {
    pub terms: Vec<ExclusionTerm>,
}

/// Keywords that imply allergen classes.
const ALLERGEN_KEYWORDS: &[(&str, &[Allergen])] = &[
    ("dairy", &[Allergen::Dairy]),
    ("milk", &[Allergen::Dairy]),
    ("lactose", &[Allergen::Dairy]),
    ("cheese", &[Allergen::Dairy]),
    ("paneer", &[Allergen::Dairy]),
    ("butter", &[Allergen::Dairy]),
    ("ghee", &[Allergen::Dairy]),
    ("cream", &[Allergen::Dairy]),
    ("yogurt", &[Allergen::Dairy]),
    ("yoghurt", &[Allergen::Dairy]),
    ("curd", &[Allergen::Dairy]),
    ("whey", &[Allergen::Dairy]),
    ("casein", &[Allergen::Dairy]),
    ("gluten", &[Allergen::Gluten]),
    ("wheat", &[Allergen::Gluten]),
    ("celiac", &[Allergen::Gluten]),
    ("coeliac", &[Allergen::Gluten]),
    ("barley", &[Allergen::Gluten]),
    ("rye", &[Allergen::Gluten]),
    ("peanut", &[Allergen::Peanut]),
    ("groundnut", &[Allergen::Peanut]),
    ("nut", &[Allergen::TreeNut, Allergen::Peanut]),
    ("tree nut", &[Allergen::TreeNut]),
    ("almond", &[Allergen::TreeNut]),
    ("cashew", &[Allergen::TreeNut]),
    ("walnut", &[Allergen::TreeNut]),
    ("pistachio", &[Allergen::TreeNut]),
    ("hazelnut", &[Allergen::TreeNut]),
    ("pecan", &[Allergen::TreeNut]),
    ("soy", &[Allergen::Soy]),
    ("soya", &[Allergen::Soy]),
    ("tofu", &[Allergen::Soy]),
    ("egg", &[Allergen::Egg]),
    ("sesame", &[Allergen::Sesame]),
    ("tahini", &[Allergen::Sesame]),
    ("fish", &[Allergen::Fish]),
    ("seafood", &[Allergen::Fish, Allergen::Shellfish]),
    ("shellfish", &[Allergen::Shellfish]),
    ("shrimp", &[Allergen::Shellfish]),
    ("prawn", &[Allergen::Shellfish]),
    ("crab", &[Allergen::Shellfish]),
    ("lobster", &[Allergen::Shellfish]),
    ("mustard", &[Allergen::Mustard]),
    ("coconut", &[Allergen::Coconut]),
];

fn tokens(s: &str) -> Vec<String> {
    normalize_name(s).split(' ').filter(|w| !w.is_empty()).map(singularize).collect()
}

fn contains_seq(hay: &[String], needle: &[String]) -> bool {
    !needle.is_empty() && hay.windows(needle.len()).any(|w| w == needle)
}

impl ExclusionSet {
    pub fn new(allergies: &[String], avoid: &[String]) -> Self {
        let mk = |raw: &String, is_allergy: bool| {
            let toks = tokens(raw);
            let mut allergens: Vec<Allergen> = ALLERGEN_KEYWORDS
                .iter()
                .filter(|(kw, _)| contains_seq(&toks, &tokens(kw)))
                .flat_map(|(_, a)| a.iter().copied())
                .collect();
            // "peanut" should not also imply tree nuts via the bare "nut" keyword.
            if toks.iter().any(|t| t == "peanut" || t == "groundnut") && !toks.iter().any(|t| t == "nut") {
                allergens.retain(|a| *a != Allergen::TreeNut);
            }
            allergens.sort();
            allergens.dedup();
            ExclusionTerm { raw: raw.clone(), tokens: toks, allergens, is_allergy }
        };
        let terms = allergies
            .iter()
            .map(|a| mk(a, true))
            .chain(avoid.iter().map(|a| mk(a, false)))
            .filter(|t| !t.tokens.is_empty())
            .collect();
        Self { terms }
    }

    pub fn is_empty(&self) -> bool {
        self.terms.is_empty()
    }

    pub fn has_allergies(&self) -> bool {
        self.terms.iter().any(|t| t.is_allergy)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Violation {
    pub ingredient: String,
    pub term: String,
    pub is_allergy: bool,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum IngredientSafety {
    NoConflict,
    Violates(Violation),
    /// Not in the dataset; only the name could be checked.
    Unknown,
}

pub fn check_ingredient(name: &str, db: &dyn NutritionSource, ex: &ExclusionSet) -> IngredientSafety {
    let record = db.lookup(name);
    let mut names = vec![tokens(name)];
    if let Some(r) = record {
        names.push(tokens(&r.name));
        names.extend(r.aliases.iter().map(|a| tokens(a)));
    }
    for term in &ex.terms {
        // Forward: the term appears in the ingredient's name or aliases.
        // Reverse: the ingredient as written appears inside the term
        // ("peanut" vs "peanut butter"). Aliases are not reverse-matched, so a
        // generic alias like "oil" does not trip on "olive oil".
        let by_name = names.iter().any(|n| contains_seq(n, &term.tokens)) || contains_seq(&term.tokens, &names[0]);
        let by_allergen = record.and_then(|r| r.allergens.iter().find(|a| term.allergens.contains(a)));
        if by_name || by_allergen.is_some() {
            let reason = match by_allergen {
                Some(a) => format!("{name} contains {}", a.label()),
                None => format!("{name} matches \"{}\"", term.raw),
            };
            return IngredientSafety::Violates(Violation {
                ingredient: name.to_string(),
                term: term.raw.clone(),
                is_allergy: term.is_allergy,
                reason,
            });
        }
    }
    if record.is_none() { IngredientSafety::Unknown } else { IngredientSafety::NoConflict }
}

#[derive(Debug, Clone, PartialEq)]
pub struct RecipeSafety {
    pub violations: Vec<Violation>,
    pub diet_violations: Vec<String>,
    pub report: SafetyReport,
}

impl RecipeSafety {
    pub fn is_acceptable(&self) -> bool {
        self.violations.is_empty() && self.diet_violations.is_empty()
    }
}

/// Check every ingredient name against exclusions and the requested diet.
pub fn check_recipe<'a>(
    ingredient_names: impl IntoIterator<Item = &'a str>,
    db: &dyn NutritionSource,
    ex: &ExclusionSet,
    diet: DietClass,
) -> RecipeSafety {
    let mut violations = Vec::new();
    let mut unknown = Vec::new();
    let mut diet_violations = Vec::new();
    let mut diet_unknown = Vec::new();

    for name in ingredient_names {
        match check_ingredient(name, db, ex) {
            IngredientSafety::Violates(v) => violations.push(v),
            IngredientSafety::Unknown => unknown.push(name.to_string()),
            IngredientSafety::NoConflict => {}
        }
        match db.lookup(name) {
            Some(r) if !r.allows_diet(diet) => diet_violations.push(name.to_string()),
            None if diet != DietClass::Omnivore => diet_unknown.push(name.to_string()),
            _ => {}
        }
    }

    let mut notes = Vec::new();
    let allergen_status = if ex.is_empty() {
        AllergenStatus::NotApplicable
    } else if unknown.is_empty() {
        notes.push(
            "No conflicts with your exclusions were found in the listed ingredients. Always check product labels for cross-contamination."
                .into(),
        );
        AllergenStatus::NoConflictsFound
    } else {
        notes.push(format!(
            "Could not confirm allergen safety for {}: not in the ingredient dataset. Check labels before cooking.",
            unknown.join(", ")
        ));
        AllergenStatus::Uncertain
    };
    if !diet_unknown.is_empty() {
        notes.push(format!("Could not confirm that {} fits your diet.", diet_unknown.join(", ")));
    }

    RecipeSafety {
        report: SafetyReport { allergen_status, diet_verified: diet_unknown.is_empty() && diet_violations.is_empty(), notes },
        violations,
        diet_violations,
    }
}
