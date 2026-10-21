use menugoblin_backend::nutrition::calc::calculate;
use menugoblin_backend::nutrition::{DietClass, QuantifiedIngredient, StaticNutritionDb, Unit};
use menugoblin_backend::recipes::model::{AllergenStatus, NutritionTargets, Preferences, TargetPriority, TargetStatus};
use menugoblin_backend::validation::safety::{check_ingredient, IngredientSafety};
use menugoblin_backend::validation::{assess_targets, check_recipe, check_recipe_targets, validate_preferences, ExclusionSet};

fn prefs(ings: &[&str]) -> Preferences {
    Preferences { ingredients: ings.iter().map(|s| s.to_string()).collect(), ..Default::default() }
}

fn s(v: &[&str]) -> Vec<String> {
    v.iter().map(|x| x.to_string()).collect()
}

#[test]
fn missing_fields_take_defaults() {
    let p: Preferences = serde_json::from_str(r#"{"ingredients":["paneer"]}"#).unwrap();
    let v = validate_preferences(&p).unwrap();
    assert_eq!(v.servings, 2);
    assert_eq!(v.max_cook_minutes, 20);
    assert_eq!(v.targets.calories, 550.0);
    assert!(v.include_pantry_staples);
}

#[test]
fn splits_trims_and_dedupes_ingredients() {
    let v = validate_preferences(&prefs(&["paneer, spinach ,Rice", "  rice ", "<script>tomatoes</script>"])).unwrap();
    assert_eq!(v.ingredients, s(&["paneer", "spinach", "Rice", "scripttomatoes/script"]));
}

#[test]
fn rejects_missing_ingredients() {
    let errs = validate_preferences(&prefs(&[" ", ","])).unwrap_err();
    assert!(errs.iter().any(|e| e.field == "ingredients"));
}

#[test]
fn reports_every_invalid_field() {
    let mut p = prefs(&["rice"]);
    p.targets.calories = 100.0;
    p.targets.protein_g = 90.0;
    p.targets.fat_g = Some(-1.0);
    p.servings = 0;
    p.max_cook_minutes = 15;
    let fields: Vec<String> = validate_preferences(&p).unwrap_err().into_iter().map(|e| e.field).collect();
    for f in ["targets.calories", "targets.protein_g", "targets.fat_g", "servings", "max_cook_minutes"] {
        assert!(fields.contains(&f.to_string()), "missing error for {f}: {fields:?}");
    }
}

#[test]
fn rejects_non_finite_and_overlong_values() {
    let mut p = prefs(&[&"x".repeat(80)]);
    p.targets.calories = f64::NAN;
    let fields: Vec<String> = validate_preferences(&p).unwrap_err().into_iter().map(|e| e.field).collect();
    assert!(fields.contains(&"targets.calories".to_string()));
    assert!(fields.contains(&"ingredients".to_string()));
}

#[test]
fn allergy_matches_allergen_family_through_dataset_tags() {
    let db = StaticNutritionDb::builtin();
    let ex = ExclusionSet::new(&s(&["dairy"]), &[]);
    for name in ["paneer", "ghee", "curd", "greek yogurt", "butter"] {
        assert!(matches!(check_ingredient(name, &db, &ex), IngredientSafety::Violates(_)), "{name} should violate dairy");
    }
    assert_eq!(check_ingredient("tofu", &db, &ex), IngredientSafety::NoConflict);
}

#[test]
fn nut_allergy_covers_peanuts_and_tree_nuts_but_peanut_allergy_is_specific() {
    let db = StaticNutritionDb::builtin();
    let nuts = ExclusionSet::new(&s(&["nuts"]), &[]);
    assert!(matches!(check_ingredient("peanut butter", &db, &nuts), IngredientSafety::Violates(_)));
    assert!(matches!(check_ingredient("cashews", &db, &nuts), IngredientSafety::Violates(_)));
    let peanut = ExclusionSet::new(&s(&["peanuts"]), &[]);
    assert!(matches!(check_ingredient("groundnuts", &db, &peanut), IngredientSafety::Violates(_)));
    assert_eq!(check_ingredient("almonds", &db, &peanut), IngredientSafety::NoConflict);
}

#[test]
fn hidden_allergens_in_compound_ingredients_are_caught() {
    let db = StaticNutritionDb::builtin();
    let ex = ExclusionSet::new(&s(&["sesame", "gluten"]), &[]);
    assert!(matches!(check_ingredient("hummus", &db, &ex), IngredientSafety::Violates(_)));
    assert!(matches!(check_ingredient("soy sauce", &db, &ex), IngredientSafety::Violates(_)));
    assert!(matches!(check_ingredient("roti", &db, &ex), IngredientSafety::Violates(_)));
}

#[test]
fn avoid_list_matches_names_without_overreaching() {
    let db = StaticNutritionDb::builtin();
    let ex = ExclusionSet::new(&[], &s(&["mushrooms", "olive oil"]));
    assert!(matches!(check_ingredient("button mushrooms", &db, &ex), IngredientSafety::Violates(_)));
    assert!(matches!(check_ingredient("olive oil", &db, &ex), IngredientSafety::Violates(_)));
    assert_eq!(check_ingredient("vegetable oil", &db, &ex), IngredientSafety::NoConflict);
}

#[test]
fn unknown_ingredients_make_allergen_status_uncertain() {
    let db = StaticNutritionDb::builtin();
    let ex = ExclusionSet::new(&s(&["peanuts"]), &[]);
    let r = check_recipe(["rice", "mystery spice mix"], &db, &ex, DietClass::Omnivore);
    assert!(r.is_acceptable());
    assert_eq!(r.report.allergen_status, AllergenStatus::Uncertain);
    assert!(r.report.notes[0].contains("mystery spice mix"));

    let clear = check_recipe(["rice", "spinach"], &db, &ex, DietClass::Omnivore);
    assert_eq!(clear.report.allergen_status, AllergenStatus::NoConflictsFound);
    let none = check_recipe(["rice"], &db, &ExclusionSet::default(), DietClass::Omnivore);
    assert_eq!(none.report.allergen_status, AllergenStatus::NotApplicable);
}

#[test]
fn diet_violations_are_detected() {
    let db = StaticNutritionDb::builtin();
    let ex = ExclusionSet::default();
    let vegan = check_recipe(["tofu", "honey", "paneer"], &db, &ex, DietClass::Vegan);
    assert_eq!(vegan.diet_violations, s(&["honey", "paneer"]));
    let veg = check_recipe(["paneer", "chicken breast"], &db, &ex, DietClass::Vegetarian);
    assert_eq!(veg.diet_violations, s(&["chicken breast"]));
    let unknown = check_recipe(["quorn"], &db, &ex, DietClass::Vegan);
    assert!(!unknown.report.diet_verified);
}

#[test]
fn infeasible_targets_are_flagged() {
    let t = NutritionTargets { calories: 250.0, protein_g: 70.0, ..Default::default() };
    let a = assess_targets(&t);
    assert!(a.infeasible);
    assert!(a.warnings[0].contains("280 kcal"));

    let t = NutritionTargets { calories: 500.0, protein_g: 30.0, carbs_g: Some(120.0), fat_g: Some(40.0), ..Default::default() };
    assert!(assess_targets(&t).infeasible, "30*4+120*4+40*9 = 960 kcal vs 500");

    let ok = NutritionTargets { calories: 600.0, protein_g: 35.0, carbs_g: Some(65.0), fat_g: Some(20.0), ..Default::default() };
    let a = assess_targets(&ok);
    assert!(!a.infeasible && a.warnings.is_empty(), "{a:?}");

    let dense = NutritionTargets { calories: 300.0, protein_g: 50.0, ..Default::default() };
    let a = assess_targets(&dense);
    assert!(!a.infeasible && a.warnings.len() == 1);
}

fn report(lines: &[(&str, f64)], servings: u32) -> menugoblin_backend::nutrition::NutritionReport {
    let db = StaticNutritionDb::builtin();
    let l: Vec<QuantifiedIngredient> = lines.iter().map(|(n, g)| QuantifiedIngredient { name: n.to_string(), quantity: *g, unit: Unit::G }).collect();
    calculate(&l, servings, &db)
}

#[test]
fn recipe_target_status_and_explanations() {
    // ~ 553 kcal, 39.5 g protein per serving.
    let r = report(&[("paneer", 200.0), ("spinach", 100.0)], 1);
    let t = NutritionTargets { calories: 550.0, protein_g: 35.0, ..Default::default() };
    let ok = check_recipe_targets(&r, &t, &assess_targets(&t));
    assert_eq!(ok.status, TargetStatus::OnTarget, "{ok:?}");

    let t = NutritionTargets { calories: 400.0, protein_g: 35.0, ..Default::default() };
    let off = check_recipe_targets(&r, &t, &assess_targets(&t));
    assert_eq!(off.status, TargetStatus::OffTarget);
    assert!(off.explanations.iter().any(|e| e.contains("above") && e.contains("paneer")), "{off:?}");

    let t = NutritionTargets { calories: 550.0, protein_g: 70.0, priority: TargetPriority::Protein, ..Default::default() };
    let low = check_recipe_targets(&r, &t, &assess_targets(&t));
    assert!(low.explanations.iter().any(|e| e.contains("Protein is")));
    assert_ne!(low.status, TargetStatus::OnTarget);
}

#[test]
fn infeasible_request_marks_recipe_infeasible_and_unverifiable_nutrition_skips_checks() {
    let r = report(&[("paneer", 200.0)], 1);
    let t = NutritionTargets { calories: 250.0, protein_g: 70.0, ..Default::default() };
    assert_eq!(check_recipe_targets(&r, &t, &assess_targets(&t)).status, TargetStatus::Infeasible);

    let u = report(&[("seitan", 300.0), ("spinach", 10.0)], 1);
    let t = NutritionTargets::default();
    let c = check_recipe_targets(&u, &t, &assess_targets(&t));
    assert_eq!(c.status, TargetStatus::Unverifiable);
    assert!(c.calories_delta_pct.is_none());
}
