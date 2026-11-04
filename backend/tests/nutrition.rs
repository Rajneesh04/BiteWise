use bitewise_backend::nutrition::calc::{calculate, compare_with_model_estimate};
use bitewise_backend::nutrition::units::{from_grams, round_quantity, to_grams, ConversionError};
use bitewise_backend::nutrition::{Category, NutritionSource, NutritionStatus, QuantifiedIngredient, StaticNutritionDb, Unit};
use bitewise_backend::recipes::scaling::scale_quantities;

fn db() -> StaticNutritionDb {
    StaticNutritionDb::builtin()
}

fn line(name: &str, quantity: f64, unit: Unit) -> QuantifiedIngredient {
    QuantifiedIngredient { name: name.into(), quantity, unit }
}

fn approx(a: f64, b: f64, tol: f64) -> bool {
    (a - b).abs() <= tol
}

#[test]
fn dataset_loads_and_energy_dense_records_are_atwater_consistent() {
    let db = db();
    assert!(db.records().len() >= 90);
    for r in db.records() {
        let m = r.per_100g;
        // Hand-entered records only: USDA-sourced ones keep the database's values,
        // where carbohydrate by difference includes fibre (yeast, ketchup).
        if m.calories >= 100.0 && r.category != Category::Spice && r.source.is_none() {
            let dev = (m.atwater_calories() - m.calories).abs() / m.calories;
            assert!(dev < 0.12, "{} deviates {:.0}% from Atwater", r.name, dev * 100.0);
        }
    }
}

#[test]
fn rejects_invalid_dataset_records() {
    let bad = r#"{"ingredients":[{"name":"x","category":"grain","diet":"vegan","per_100g":{"calories":100,"protein_g":80,"carbs_g":30,"fat_g":0}}]}"#;
    assert!(StaticNutritionDb::from_json(bad).is_err());
    let negative = r#"{"ingredients":[{"name":"x","category":"grain","diet":"vegan","per_100g":{"calories":-1,"protein_g":0,"carbs_g":0,"fat_g":0}}]}"#;
    assert!(StaticNutritionDb::from_json(negative).is_err());
}

#[test]
fn lookup_handles_aliases_plurals_and_descriptors() {
    let db = db();
    assert_eq!(db.lookup("Rice").unwrap().name, "basmati rice");
    assert_eq!(db.lookup("curd").unwrap().name, "yogurt");
    assert_eq!(db.lookup("Tomato").unwrap().name, "tomatoes");
    assert_eq!(db.lookup("carrots").unwrap().name, "carrot");
    assert_eq!(db.lookup("fresh chopped spinach").unwrap().name, "spinach");
    assert_eq!(db.lookup("paneer (cubed)").unwrap().name, "paneer");
    assert!(db.lookup("dragonfruit jam").is_none());
    assert!(db.lookup("").is_none());
}

#[test]
fn cooked_lookup_does_not_silently_use_raw_record() {
    let db = db();
    assert!(db.lookup("cooked rice").is_none(), "raw rice macros must not be used for cooked rice");
    // Chickpeas are stored cooked/canned, so this is fine.
    assert_eq!(db.lookup("boiled chickpeas").unwrap().name, "chickpeas");
}

#[test]
fn unit_conversion_uses_density_and_piece_weight() {
    let db = db();
    let oil = db.lookup("olive oil").unwrap();
    assert!(approx(to_grams(1.0, Unit::Tbsp, oil).unwrap(), 13.65, 1e-9));
    assert!(approx(to_grams(2.0, Unit::Tsp, oil).unwrap(), 9.1, 1e-9));
    let eggs = db.lookup("eggs").unwrap();
    assert_eq!(to_grams(3.0, Unit::Piece, eggs).unwrap(), 150.0);
    let rice = db.lookup("rice").unwrap();
    assert_eq!(to_grams(0.5, Unit::Kg, rice).unwrap(), 500.0);
    assert!(approx(to_grams(1.0, Unit::Cup, rice).unwrap(), 204.0, 1e-9));
    assert!(approx(from_grams(204.0, Unit::Cup, rice).unwrap(), 1.0, 1e-9));
}

#[test]
fn unit_conversion_reports_missing_data_instead_of_guessing() {
    let db = db();
    let pasta = db.lookup("pasta").unwrap();
    assert!(matches!(to_grams(1.0, Unit::Cup, pasta), Err(ConversionError::MissingDensity { .. })));
    let spinach = db.lookup("spinach").unwrap();
    assert!(matches!(to_grams(1.0, Unit::Piece, spinach), Err(ConversionError::MissingPieceWeight { .. })));
    assert_eq!(to_grams(0.0, Unit::G, spinach), Err(ConversionError::InvalidQuantity));
    assert_eq!(to_grams(f64::NAN, Unit::G, spinach), Err(ConversionError::InvalidQuantity));
}

#[test]
fn unit_parsing_accepts_common_spellings() {
    assert_eq!(Unit::parse("Grams"), Some(Unit::G));
    assert_eq!(Unit::parse("tablespoons"), Some(Unit::Tbsp));
    assert_eq!(Unit::parse("cloves"), Some(Unit::Piece));
    assert_eq!(Unit::parse("tsp."), Some(Unit::Tsp));
    assert_eq!(Unit::parse("handfuls"), None);
}

#[test]
fn calculates_recipe_macros_per_serving() {
    let db = db();
    // 200 g paneer (530 kcal, 36.6 P) + 100 g spinach (23 kcal, 2.9 P), 2 servings.
    let r = calculate(&[line("paneer", 200.0, Unit::G), line("spinach", 100.0, Unit::G)], 2, &db);
    assert_eq!(r.status, NutritionStatus::Verified);
    assert_eq!(r.total.calories, 553.0);
    assert_eq!(r.per_serving.calories, 277.0); // 276.5 rounded
    assert!(approx(r.per_serving.protein_g, 19.8, 0.05));
    assert!(approx(r.per_serving.fat_g, 21.0, 0.05));
    assert!(r.is_estimate);
    assert!(r.unverified_ingredients.is_empty());
}

#[test]
fn salt_and_water_contribute_nothing() {
    let db = db();
    let r = calculate(&[line("salt", 1.0, Unit::Tsp), line("water", 500.0, Unit::Ml)], 1, &db);
    assert_eq!(r.status, NutritionStatus::Verified);
    assert_eq!(r.total.calories, 0.0);
}

#[test]
fn minor_unknown_ingredient_makes_report_partial() {
    let db = db();
    let r = calculate(
        &[line("chickpeas", 300.0, Unit::G), line("rice", 100.0, Unit::G), line("sumac", 1.0, Unit::Tsp)],
        2,
        &db,
    );
    assert_eq!(r.status, NutritionStatus::Partial);
    assert_eq!(r.unverified_ingredients, vec!["sumac".to_string()]);
    assert!(r.notes.iter().any(|n| n.contains("sumac")));
}

#[test]
fn major_unknown_ingredient_makes_report_unverifiable() {
    let db = db();
    let r = calculate(&[line("seitan", 300.0, Unit::G), line("spinach", 100.0, Unit::G)], 2, &db);
    assert_eq!(r.status, NutritionStatus::Unverifiable);
    let r2 = calculate(&[line("jackfruit", 2.0, Unit::Piece), line("dragon fruit", 1.0, Unit::Piece), line("spinach", 50.0, Unit::G)], 1, &db);
    assert_eq!(r2.status, NutritionStatus::Unverifiable);
}

#[test]
fn unconvertible_unit_is_unverified_not_invented() {
    let db = db();
    let r = calculate(&[line("pasta", 2.0, Unit::Cup), line("spinach", 1.0, Unit::Piece), line("feta", 50.0, Unit::G)], 2, &db);
    assert_eq!(r.status, NutritionStatus::Unverifiable);
    assert!(r.lines[0].issue.as_ref().unwrap().contains("density"));
    assert!(r.lines[0].macros.is_none());
}

#[test]
fn scaling_servings_scales_quantities_and_keeps_per_serving_macros() {
    let db = db();
    let base = vec![line("red lentils", 120.0, Unit::G), line("ghee", 2.0, Unit::Tsp), line("eggs", 2.0, Unit::Piece)];
    let scaled = scale_quantities(&base, 2, 4);
    assert_eq!(scaled[0].quantity, 240.0);
    assert_eq!(scaled[1].quantity, 4.0);
    assert_eq!(scaled[2].quantity, 4.0);
    let a = calculate(&base, 2, &db).per_serving;
    let b = calculate(&scaled, 4, &db).per_serving;
    assert_eq!(a, b);

    let halved = scale_quantities(&base, 4, 2);
    assert_eq!(halved[0].quantity, 60.0);
    assert_eq!(halved[2].quantity, 1.0);
}

#[test]
fn rounding_is_kitchen_friendly() {
    assert_eq!(round_quantity(7.75, Unit::Piece), 8.0);
    assert_eq!(round_quantity(0.6, Unit::Piece), 0.5);
    assert_eq!(round_quantity(123.0, Unit::G), 125.0);
    assert_eq!(round_quantity(0.1, Unit::Tsp), 0.25);
    assert_eq!(round_quantity(3.3, Unit::G), 3.5);
}

#[test]
fn model_estimate_cross_check() {
    let db = db();
    let r = calculate(&[line("paneer", 200.0, Unit::G)], 2, &db);
    assert!(compare_with_model_estimate(&r.per_serving, 270.0).is_none());
    assert!(compare_with_model_estimate(&r.per_serving, 600.0).unwrap().contains("265"));
}

#[test]
fn usda_sourced_staples_resolve_with_their_state() {
    let db = db();
    for (name, expected) in [
        ("toor dal", "toor dal"),
        ("arhar dal", "toor dal"),
        ("whole urad dal", "urad dal"),
        ("rava", "semolina"),
        ("poha", "flattened rice"),
        ("raw banana", "plantain"),
        ("kala chana", "dried chickpeas"),
        ("mutton keema", "mutton"),
        ("bhindi", "okra"),
        ("curd", "yogurt"),
    ] {
        assert_eq!(db.lookup(name).map(|r| r.name.as_str()), Some(expected), "{name}");
    }
    let toor = db.lookup("toor dal").unwrap();
    assert!(toor.source.as_deref().is_some_and(|s| s.contains("fdc_id 172436")));
    assert!(approx(toor.per_100g.protein_g, 21.7, 0.01));
    // A dry legume never falls back to a cooked/canned record by stripping "dried".
    assert!(db.lookup("dried kidney beans").is_some_and(|r| r.state.as_deref() == Some("dry")));
    assert!(db.lookup("dry chickpeas").is_some_and(|r| r.state.as_deref() == Some("dry")));
}
