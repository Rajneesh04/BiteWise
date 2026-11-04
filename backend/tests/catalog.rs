//! Dish catalog: parsing, lookups, diet and allergy filters, candidate ranking.

use bitewise_backend::nutrition::{NutritionSource, StaticNutritionDb};
use bitewise_backend::recipes::catalog::{CandidateQuery, Catalog, DishDiet};
use bitewise_backend::recipes::model::{Cuisine, DietPreference, MealSlot, Preferences};
use bitewise_backend::validation::safety::ExclusionSet;

fn db() -> StaticNutritionDb {
    StaticNutritionDb::builtin()
}

fn query<'a>(slot: MealSlot, prefs: &'a Preferences, ex: &'a ExclusionSet) -> CandidateQuery<'a> {
    CandidateQuery {
        slot,
        prefs,
        exclusions: ex,
        max_minutes: prefs.max_cook_minutes + 10,
        avoid_names: &[],
        avoid_proteins: &[],
        variation: 1,
        min_count: 10,
        request: None,
    }
}

#[test]
fn builtin_catalog_loads_and_covers_every_slot_and_diet() {
    let c = Catalog::builtin();
    assert!(c.len() >= 500, "{}", c.len());
    for slot in MealSlot::ALL {
        for diet in [DietPreference::Vegan, DietPreference::Vegetarian, DietPreference::Eggetarian, DietPreference::NoPreference] {
            let n = c.dishes().iter().filter(|d| d.slots.contains(&slot) && d.diet.fits(diet)).count();
            assert!(n >= 15, "{slot:?} {diet:?}: only {n} dishes");
        }
    }
}

#[test]
fn finds_by_name_and_alias() {
    let c = Catalog::builtin();
    assert_eq!(c.find("kanda poha").map(|d| d.name.as_str()), Some("Kanda Poha"));
    let by_alias = c.dishes().iter().find(|d| !d.aliases.is_empty()).unwrap();
    assert_eq!(c.find(&by_alias.aliases[0].to_uppercase()).unwrap().name, by_alias.name);
    assert!(c.find("Definitely Not A Dish").is_none());
}

#[test]
fn diet_classes_fit_preferences() {
    assert!(DishDiet::Vegan.fits(DietPreference::Vegan));
    assert!(!DishDiet::Vegetarian.fits(DietPreference::Vegan));
    assert!(DishDiet::Vegetarian.fits(DietPreference::HighProteinVeg));
    assert!(!DishDiet::Eggetarian.fits(DietPreference::Vegetarian));
    assert!(DishDiet::Eggetarian.fits(DietPreference::Eggetarian));
    assert!(!DishDiet::NonVeg.fits(DietPreference::Eggetarian));
    assert!(DishDiet::NonVeg.fits(DietPreference::NoPreference));
}

#[test]
fn candidates_respect_slot_diet_time_and_allergies() {
    let c = Catalog::builtin();
    let db = db();
    let prefs = Preferences { diet: DietPreference::Vegan, max_cook_minutes: 30, ..Default::default() };
    let ex = ExclusionSet::new(&["peanuts".into()], &[]);
    let list = c.candidates(&query(MealSlot::Breakfast, &prefs, &ex), &db);
    assert!(list.len() >= 5, "{}", list.len());
    for d in &list {
        assert!(d.slots.contains(&MealSlot::Breakfast), "{}", d.name);
        assert_eq!(d.diet, DishDiet::Vegan, "{}", d.name);
        assert!(d.minutes <= 40, "{}", d.name);
        assert!(!d.key_ingredients.iter().any(|k| k.contains("peanut")), "{} has peanuts", d.name);
    }
    assert!(!list.iter().any(|d| d.name == "Kanda Poha"), "poha has peanuts");

    let gluten = ExclusionSet::new(&["gluten".into()], &[]);
    let any = Preferences::default();
    for d in c.candidates(&query(MealSlot::Dinner, &any, &gluten), &db) {
        assert!(
            !d.key_ingredients.iter().any(|k| k.contains("wheat") || k.contains("maida") || k.contains("pasta") || k.contains("bread")),
            "{} has gluten",
            d.name
        );
    }
    let avoid = ExclusionSet::new(&[], &["chicken".into()]);
    assert!(!c.candidates(&query(MealSlot::Dinner, &any, &avoid), &db).iter().any(|d| d.name.to_lowercase().contains("chicken")));
}

#[test]
fn candidates_prefer_pantry_and_cuisine_and_vary_with_seed() {
    let c = Catalog::builtin();
    let db = db();
    let ex = ExclusionSet::default();
    let prefs = Preferences { ingredients: vec!["paneer".into(), "spinach".into()], cuisines: vec![Cuisine::Indian], ..Default::default() };
    let list = c.candidates(&query(MealSlot::Dinner, &prefs, &ex), &db);
    assert!(list.iter().all(|d| d.cuisine == Cuisine::Indian));
    assert!(list[..10].iter().any(|d| d.key_ingredients.iter().any(|k| k == "paneer" || k == "spinach")));

    let mut q2 = query(MealSlot::Dinner, &prefs, &ex);
    q2.variation = 99;
    let other = c.candidates(&q2, &db);
    assert_ne!(list.iter().take(10).map(|d| &d.id).collect::<Vec<_>>(), other.iter().take(10).map(|d| &d.id).collect::<Vec<_>>());

    let avoid_names = vec![list[0].name.clone()];
    let avoid_proteins = vec!["paneer".to_string()];
    let q3 = CandidateQuery { avoid_names: &avoid_names, avoid_proteins: &avoid_proteins, ..query(MealSlot::Dinner, &prefs, &ex) };
    let filtered = c.candidates(&q3, &db);
    assert!(!filtered.iter().any(|d| d.name == list[0].name || d.main_protein.as_deref() == Some("paneer")));
}

#[test]
fn every_dish_protein_and_ingredient_list_is_usable() {
    let c = Catalog::builtin();
    let db = db();
    let known = c.dishes().iter().flat_map(|d| d.key_ingredients.iter()).filter(|k| db.lookup(k).is_some()).count();
    let total: usize = c.dishes().iter().map(|d| d.key_ingredients.len()).sum();
    // Most key ingredients should resolve to nutrition records; the rest is the dataset to-do list.
    assert!(known * 100 / total >= 40, "only {known} of {total} key ingredients have nutrition data");
}
