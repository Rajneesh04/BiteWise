//! Curated dish catalog (`data/dishes.jsonl`). The planner picks dishes from
//! here instead of inventing them, so names are real, diets and main proteins
//! are known up front, and variety rules can be checked before any recipe is
//! written. Authoring rules: `data/dishes/SPEC.md`.

use std::collections::HashMap;

use serde::Deserialize;

use crate::nutrition::dataset::normalize_name;
use crate::nutrition::{Allergen, NutritionSource};
use crate::recipes::model::{Cuisine, DietPreference, HealthGoal, MealSlot, Preferences};
use crate::validation::safety::{check_ingredient, ExclusionSet, IngredientSafety};

const BUILTIN: &str = include_str!("../../data/dishes.jsonl");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DishDiet {
    Vegan,
    Vegetarian,
    Eggetarian,
    NonVeg,
}

impl DishDiet {
    /// Whether a person with `pref` can eat a dish of this diet class.
    pub fn fits(self, pref: DietPreference) -> bool {
        match pref {
            DietPreference::Vegan => self == DishDiet::Vegan,
            DietPreference::Vegetarian | DietPreference::HighProteinVeg => matches!(self, DishDiet::Vegan | DishDiet::Vegetarian),
            DietPreference::Eggetarian => self != DishDiet::NonVeg,
            DietPreference::NoPreference => true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DishKind {
    Meal,
    Curry,
    Dry,
    Rice,
    Bread,
    Snack,
    Soup,
    Salad,
    Drink,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawDish {
    name: String,
    aliases: Vec<String>,
    slots: Vec<MealSlot>,
    cuisine: Cuisine,
    region: String,
    diet: DishDiet,
    main_protein: String,
    kind: DishKind,
    serve_with: String,
    minutes: u32,
    advance_prep: Option<String>,
    key_ingredients: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Dish {
    pub id: String,
    pub name: String,
    pub aliases: Vec<String>,
    pub slots: Vec<MealSlot>,
    pub cuisine: Cuisine,
    pub region: String,
    pub diet: DishDiet,
    /// Variety key; `None` when the dish has no protein centre.
    pub main_protein: Option<String>,
    pub kind: DishKind,
    pub serve_with: String,
    pub minutes: u32,
    pub advance_prep: Option<String>,
    pub key_ingredients: Vec<String>,
    /// Derived from the name and key ingredients.
    pub allergens: Vec<Allergen>,
}

impl Dish {
    /// One-line description for the planner: name, then [`Self::notes`].
    pub fn brief(&self) -> String {
        format!("{} {}", self.name, self.notes())
    }

    /// Region, time, advance prep, main protein, key ingredients and accompaniment.
    pub fn notes(&self) -> String {
        let mut s = format!("({}, {} min", self.region, self.minutes);
        if let Some(a) = &self.advance_prep {
            s.push_str(&format!("; in advance: {a}"));
        }
        s.push_str(&format!(
            "): main protein {}; key ingredients {}",
            self.main_protein.as_deref().unwrap_or("none"),
            self.key_ingredients.join(", ")
        ));
        if !self.serve_with.is_empty() {
            s.push_str(&format!("; served with {}", self.serve_with));
        }
        s
    }
}

#[derive(Debug, thiserror::Error)]
#[error("dish catalog line {line}: {message}")]
pub struct CatalogError {
    pub line: usize,
    pub message: String,
}

#[derive(Debug, Clone)]
pub struct Catalog {
    dishes: Vec<Dish>,
    index: HashMap<String, usize>,
}

/// Words that imply an allergen even when the ingredient isn't in the nutrition data.
const ALLERGEN_WORDS: &[(&str, Allergen)] = &[
    ("paneer", Allergen::Dairy),
    ("milk", Allergen::Dairy),
    ("ghee", Allergen::Dairy),
    ("butter", Allergen::Dairy),
    ("cream", Allergen::Dairy),
    ("cheese", Allergen::Dairy),
    ("cheddar", Allergen::Dairy),
    ("mozzarella", Allergen::Dairy),
    ("parmesan", Allergen::Dairy),
    ("feta", Allergen::Dairy),
    ("yogurt", Allergen::Dairy),
    ("curd", Allergen::Dairy),
    ("khoya", Allergen::Dairy),
    ("malai", Allergen::Dairy),
    ("buttermilk", Allergen::Dairy),
    ("mayonnaise", Allergen::Egg),
    ("egg", Allergen::Egg),
    ("eggs", Allergen::Egg),
    ("wheat", Allergen::Gluten),
    ("atta", Allergen::Gluten),
    ("maida", Allergen::Gluten),
    ("semolina", Allergen::Gluten),
    ("rava", Allergen::Gluten),
    ("sooji", Allergen::Gluten),
    ("suji", Allergen::Gluten),
    ("bread", Allergen::Gluten),
    ("pav", Allergen::Gluten),
    ("bun", Allergen::Gluten),
    ("pasta", Allergen::Gluten),
    ("spaghetti", Allergen::Gluten),
    ("penne", Allergen::Gluten),
    ("macaroni", Allergen::Gluten),
    ("lasagna", Allergen::Gluten),
    ("noodles", Allergen::Gluten),
    ("vermicelli", Allergen::Gluten),
    ("dalia", Allergen::Gluten),
    ("tortilla", Allergen::Gluten),
    ("pita", Allergen::Gluten),
    ("pizza", Allergen::Gluten),
    ("couscous", Allergen::Gluten),
    ("barley", Allergen::Gluten),
    ("soy", Allergen::Soy),
    ("soya", Allergen::Soy),
    ("tofu", Allergen::Soy),
    ("tempeh", Allergen::Soy),
    ("edamame", Allergen::Soy),
    ("peanut", Allergen::Peanut),
    ("peanuts", Allergen::Peanut),
    ("groundnut", Allergen::Peanut),
    ("cashew", Allergen::TreeNut),
    ("cashews", Allergen::TreeNut),
    ("almond", Allergen::TreeNut),
    ("almonds", Allergen::TreeNut),
    ("walnut", Allergen::TreeNut),
    ("walnuts", Allergen::TreeNut),
    ("pistachio", Allergen::TreeNut),
    ("pistachios", Allergen::TreeNut),
    ("sesame", Allergen::Sesame),
    ("tahini", Allergen::Sesame),
    ("fish", Allergen::Fish),
    ("salmon", Allergen::Fish),
    ("tuna", Allergen::Fish),
    ("prawn", Allergen::Shellfish),
    ("prawns", Allergen::Shellfish),
    ("shrimp", Allergen::Shellfish),
    ("crab", Allergen::Shellfish),
    ("mustard", Allergen::Mustard),
    ("coconut", Allergen::Coconut),
];

/// "coconut milk" and "peanut butter" are not dairy; "buckwheat" is not wheat.
fn word_allergens(ingredient: &str) -> Vec<Allergen> {
    let norm = normalize_name(ingredient);
    let words: Vec<&str> = norm.split(' ').collect();
    let plant_milk = norm.contains("coconut milk")
        || norm.contains("coconut cream")
        || norm.contains("peanut butter")
        || norm.contains("almond milk")
        || norm.contains("soy milk");
    let mut out: Vec<Allergen> =
        ALLERGEN_WORDS.iter().filter(|(w, _)| words.contains(w)).map(|(_, a)| *a).filter(|a| !(plant_milk && *a == Allergen::Dairy)).collect();
    if norm.contains("buckwheat") {
        out.retain(|a| *a != Allergen::Gluten);
    }
    out
}

pub fn key(name: &str) -> String {
    normalize_name(name)
}

fn slug(name: &str) -> String {
    key(name).replace(' ', "-")
}

impl Catalog {
    pub fn builtin() -> Self {
        Self::from_jsonl(BUILTIN).expect("built-in dish catalog is valid")
    }

    pub fn from_jsonl(text: &str) -> Result<Self, CatalogError> {
        let mut dishes: Vec<Dish> = Vec::new();
        let mut index: HashMap<String, usize> = HashMap::new();
        for (i, line) in text.lines().enumerate() {
            let line_no = i + 1;
            if line.trim().is_empty() {
                continue;
            }
            let raw: RawDish = serde_json::from_str(line).map_err(|e| CatalogError { line: line_no, message: e.to_string() })?;
            if raw.slots.is_empty() || raw.key_ingredients.is_empty() || raw.name.trim().is_empty() {
                return Err(CatalogError { line: line_no, message: "name, slots and key_ingredients are required".into() });
            }
            let mut allergens: Vec<Allergen> = raw.key_ingredients.iter().flat_map(|k| word_allergens(k)).collect();
            allergens.sort();
            allergens.dedup();
            let protein = raw.main_protein.trim().to_lowercase();
            let dish = Dish {
                id: slug(&raw.name),
                main_protein: (protein != "none" && !protein.is_empty()).then_some(protein),
                name: raw.name.trim().to_string(),
                aliases: raw.aliases,
                slots: raw.slots,
                cuisine: raw.cuisine,
                region: raw.region,
                diet: raw.diet,
                kind: raw.kind,
                serve_with: raw.serve_with,
                minutes: raw.minutes,
                advance_prep: raw.advance_prep,
                key_ingredients: raw.key_ingredients,
                allergens,
            };
            let n = dishes.len();
            for k in std::iter::once(key(&dish.name)).chain(dish.aliases.iter().map(|a| key(a))) {
                if let Some(prev) = index.insert(k.clone(), n)
                    && prev != n
                {
                    return Err(CatalogError { line: line_no, message: format!("\"{k}\" is already used by {}", dishes[prev].name) });
                }
            }
            dishes.push(dish);
        }
        Ok(Self { dishes, index })
    }

    pub fn len(&self) -> usize {
        self.dishes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.dishes.is_empty()
    }

    pub fn dishes(&self) -> &[Dish] {
        &self.dishes
    }

    /// A dish by its name or one of its aliases (case and punctuation insensitive).
    pub fn find(&self, name: &str) -> Option<&Dish> {
        self.index.get(&key(name)).map(|i| &self.dishes[*i])
    }

    /// Catalog dishes named in `text` (by name or alias), longest names first.
    pub fn mentioned(&self, text: &str) -> Vec<&Dish> {
        let hay = format!(" {} ", normalize_name(text));
        // (matched words, dish), longest match first.
        let mut hits: Vec<(String, &Dish)> = Vec::new();
        for d in &self.dishes {
            let best = std::iter::once(&d.name)
                .chain(d.aliases.iter())
                .map(|n| key(n))
                .filter(|k| k.len() >= 4 && hay.contains(&format!(" {k} ")))
                .max_by_key(|k| k.len());
            if let Some(k) = best {
                hits.push((k, d));
            }
        }
        hits.sort_by_key(|h| std::cmp::Reverse(h.0.len()));
        // Drop matches inside a longer match ("dosa" inside "masala dosa", "rajma" inside "rajma chawal").
        let mut kept: Vec<(String, &Dish)> = Vec::new();
        for (k, d) in hits {
            if !kept.iter().any(|(longer, _)| format!(" {longer} ").contains(&format!(" {k} "))) {
                kept.push((k, d));
            }
        }
        kept.into_iter().map(|(_, d)| d).collect()
    }

    /// Whether `d` fits the slot, diet, time limit, allergies and avoid list in
    /// `q` (names and proteins to avoid are not checked).
    pub fn suits(&self, d: &Dish, q: &CandidateQuery<'_>, db: &dyn NutritionSource) -> bool {
        d.slots.contains(&q.slot)
            && (d.kind != DishKind::Drink || matches!(q.slot, MealSlot::Snack | MealSlot::Breakfast))
            && d.diet.fits(q.prefs.diet)
            && d.minutes <= q.max_minutes
            && !excluded(d, q.exclusions, db)
    }

    /// Dishes that suit `q`, best first. Filters: slot, diet, allergies and
    /// avoid list, time limit, names to avoid. Cuisine preferences filter too,
    /// unless fewer than `q.min_count` dishes would remain.
    pub fn candidates(&self, q: &CandidateQuery<'_>, db: &dyn NutritionSource) -> Vec<&Dish> {
        let avoid: Vec<String> = q.avoid_names.iter().map(|n| key(n)).collect();
        let pantry: Vec<String> = q.prefs.ingredients.iter().map(|i| canonical(i, db)).collect();
        let cuisines = q.prefs.effective_cuisines();
        let high_protein = q.prefs.diet == DietPreference::HighProteinVeg || q.prefs.goal == HealthGoal::HighProtein;

        let eligible: Vec<&Dish> = self
            .dishes
            .iter()
            .filter(|d| d.slots.contains(&q.slot))
            .filter(|d| d.kind != DishKind::Drink || matches!(q.slot, MealSlot::Snack | MealSlot::Breakfast))
            .filter(|d| d.diet.fits(q.prefs.diet))
            .filter(|d| d.minutes <= q.max_minutes)
            .filter(|d| !avoid.contains(&key(&d.name)) && !d.aliases.iter().any(|a| avoid.contains(&key(a))))
            .filter(|d| d.main_protein.as_ref().is_none_or(|p| !q.avoid_proteins.contains(p)))
            .filter(|d| !excluded(d, q.exclusions, db))
            .filter(|d| q.request.is_none_or(|t| !request_excludes(d, t)))
            .collect();
        let asked = |d: &Dish| q.request.is_some_and(|t| request_score(d, t) > 0);
        let preferred: Vec<&Dish> = if cuisines.is_empty() {
            eligible.clone()
        } else {
            eligible.iter().copied().filter(|d| cuisines.contains(&d.cuisine) || asked(d)).collect()
        };
        let pool = if preferred.len() >= q.min_count || preferred.len() == eligible.len() { preferred } else { eligible };

        let mut scored: Vec<(f64, &Dish)> = pool
            .into_iter()
            .map(|d| {
                let hits = d.key_ingredients.iter().filter(|k| pantry.iter().any(|p| same_ingredient(p, &canonical(k, db)))).count() as f64;
                let pantry_score =
                    if q.prefs.include_pantry_staples { hits * 1.5 } else { hits * 2.5 - (d.key_ingredients.len() as f64 - hits) * 0.5 };
                let protein_score = if high_protein && d.main_protein.is_some() { 3.0 } else { 0.0 };
                let jitter = (mix(q.variation, &d.id) % 1000) as f64 / 1000.0 * 2.5;
                let request_boost = q.request.map(|t| request_score(d, t) as f64 * 6.0).unwrap_or(0.0);
                (pantry_score + protein_score + jitter + request_boost, d)
            })
            .collect();
        scored.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.id.cmp(&b.1.id)));
        scored.into_iter().map(|(_, d)| d).collect()
    }
}

/// Inputs for [`Catalog::candidates`].
pub struct CandidateQuery<'a> {
    pub slot: MealSlot,
    /// Validated preferences (diet, cuisines, pantry, goal).
    pub prefs: &'a Preferences,
    pub exclusions: &'a ExclusionSet,
    /// Total minutes allowed, including any slack.
    pub max_minutes: u32,
    pub avoid_names: &'a [String],
    pub avoid_proteins: &'a [String],
    pub variation: u64,
    /// Keep the cuisine filter only if at least this many dishes remain.
    pub min_count: usize,
    /// The person's free-text request, parsed. Wanted words boost dishes (and
    /// let them past the cuisine filter); "no X" words exclude them.
    pub request: Option<&'a RequestTerms>,
}

/// Words pulled from a free-text request such as "more South Indian, no paneer".
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RequestTerms {
    pub want: Vec<String>,
    pub avoid: Vec<String>,
    /// The normalized request, for matching dish names.
    pub text: String,
}

const STOPWORDS: &[&str] = &[
    "a",
    "an",
    "and",
    "any",
    "are",
    "as",
    "at",
    "be",
    "but",
    "can",
    "day",
    "days",
    "dish",
    "dishes",
    "do",
    "for",
    "from",
    "have",
    "i",
    "id",
    "if",
    "in",
    "include",
    "instead",
    "is",
    "it",
    "its",
    "just",
    "like",
    "make",
    "me",
    "meal",
    "meals",
    "more",
    "my",
    "of",
    "on",
    "one",
    "or",
    "please",
    "put",
    "some",
    "something",
    "that",
    "the",
    "this",
    "to",
    "try",
    "want",
    "we",
    "week",
    "with",
    "would",
    "food",
    "foods",
    "style",
    "type",
    "kind",
    "add",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
    "today",
    "tomorrow",
    "breakfast",
    "lunch",
    "dinner",
    "snack",
    "snacks",
    "lot",
    "lots",
    "less",
    "very",
    "really",
    "also",
    "maybe",
    "should",
    "could",
    "will",
    "get",
    "give",
    "days",
    "twice",
    "once",
    "every",
    "each",
    // Diet and taste words: the diet is enforced separately, and no dish is tagged "tasty".
    "veg",
    "veggie",
    "vegetarian",
    "vegan",
    "nonveg",
    "healthy",
    "tasty",
    "nice",
    "good",
    "yummy",
    "simple",
    "easy",
    "home",
    "homemade",
    "proper",
    "light",
    "heavy",
    "spicy",
    "mild",
    "quick",
    "fast",
    "different",
    "new",
    "another",
    "else",
    "instead",
    "version",
    "recipe",
];
const NEGATORS: &[&str] = &["no", "not", "without", "avoid", "skip", "dont", "don", "never", "except", "hate", "dislike", "nothing"];
/// Words that end a negation ("no paneer but more dal").
const POSITIVE: &[&str] = &["but", "and", "more", "extra", "include", "add", "want", "with", "instead", "prefer", "love", "like"];

impl RequestTerms {
    pub fn parse(text: &str) -> Self {
        let (mut want, mut avoid) = (Vec::new(), Vec::new());
        // Negation lasts to the end of its clause, at most two content words.
        for clause in text.split([',', '.', ';', '!', '?', '\n', '&']) {
            let norm = normalize_name(clause);
            let mut negate = 0usize;
            for w in norm.split(' ').filter(|w| !w.is_empty()) {
                if NEGATORS.contains(&w) {
                    negate = 2;
                    continue;
                }
                if POSITIVE.contains(&w) {
                    negate = 0;
                }
                if w.len() < 3 || STOPWORDS.contains(&w) {
                    continue;
                }
                let w = crate::nutrition::dataset::singularize(w);
                if negate > 0 {
                    negate -= 1;
                    if !avoid.contains(&w) {
                        avoid.push(w);
                    }
                } else if !want.contains(&w) {
                    want.push(w);
                }
            }
        }
        want.retain(|w| !avoid.contains(w));
        Self { want, avoid, text: normalize_name(text) }
    }

    pub fn is_empty(&self) -> bool {
        self.want.is_empty() && self.avoid.is_empty()
    }
}

/// Searchable words for a dish: name, aliases, region, cuisine, kind, protein, key ingredients.
fn dish_words(d: &Dish) -> Vec<String> {
    let mut text =
        format!("{} {} {} {:?} {:?} {}", d.name, d.aliases.join(" "), d.region, d.cuisine, d.kind, d.main_protein.as_deref().unwrap_or(""));
    for k in &d.key_ingredients {
        text.push(' ');
        text.push_str(k);
    }
    normalize_name(&text).split(' ').map(crate::nutrition::dataset::singularize).collect()
}

/// How many wanted request words the dish matches.
pub fn request_score(d: &Dish, terms: &RequestTerms) -> usize {
    let words = dish_words(d);
    terms.want.iter().filter(|w| words.contains(w)).count()
}

fn request_excludes(d: &Dish, terms: &RequestTerms) -> bool {
    let words = dish_words(d);
    terms.avoid.iter().any(|w| words.contains(w))
}

fn excluded(d: &Dish, ex: &ExclusionSet, db: &dyn NutritionSource) -> bool {
    if ex.is_empty() {
        return false;
    }
    if ex.terms.iter().any(|t| t.allergens.iter().any(|a| d.allergens.contains(a))) {
        return true;
    }
    std::iter::once(d.name.as_str())
        .chain(d.key_ingredients.iter().map(String::as_str))
        .any(|i| matches!(check_ingredient(i, db, ex), IngredientSafety::Violates(_)))
}

fn canonical(name: &str, db: &dyn NutritionSource) -> String {
    db.lookup(name).map(|r| r.name.clone()).unwrap_or_else(|| key(name))
}

fn same_ingredient(a: &str, b: &str) -> bool {
    a == b || (a.len() > 3 && b.split(' ').any(|w| w == a)) || (b.len() > 3 && a.split(' ').any(|w| w == b))
}

/// Stable per-dish pseudo-random number for a variation seed (FNV-1a).
fn mix(variation: u64, id: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325 ^ variation.wrapping_mul(0x9E3779B97F4A7C15);
    for b in id.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h ^ (h >> 29)
}
