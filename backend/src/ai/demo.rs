//! Deterministic demo generator. Used when no provider credentials are
//! configured. Results come from hand-written templates, adapted to the user's
//! vegetables, targets and servings, and are labelled as demo output.

use std::sync::Arc;

use async_trait::async_trait;

use super::{DraftIngredient, DraftRecipe, DraftSubstitute, GenerationContext, GenerationError, RecipeGenerator};
use crate::nutrition::calc::calculate;
use crate::nutrition::units::round_quantity;
use crate::nutrition::{Category, NutritionSource, QuantifiedIngredient, Unit};
use crate::recipes::model::{
    Cuisine, DietPreference, GenerationMode, GenerationSource, HealthGoal, MealSlot, Recipe, SubstitutionHint, TargetPriority,
};
use crate::recipes::substitutes::{dataset_candidates, CandidateQuery};
use crate::validation::safety::{check_ingredient, ExclusionSet, IngredientSafety};

use Unit::{Ml, Piece, Tbsp, Tsp, G};

type Item = (&'static str, f64, Unit);

use MealSlot::{Breakfast, Dinner, Lunch, Snack};
const MAIN: &[MealSlot] = &[Lunch, Dinner];
const MAIN_OR_BREAKFAST: &[MealSlot] = &[Breakfast, Lunch, Dinner];
const MAIN_OR_SNACK: &[MealSlot] = &[Lunch, Snack, Dinner];
const BREAKFAST: &[MealSlot] = &[Breakfast];
const SNACK: &[MealSlot] = &[Snack];

struct Template {
    key: &'static str,
    name: &'static str,
    traditional_name: Option<&'static str>,
    description: &'static str,
    cuisine: Cuisine,
    /// Meal slots this dish suits.
    slots: &'static [MealSlot],
    prep: u32,
    cook: u32,
    /// Per-serving quantities.
    items: &'static [Item],
    /// Grams per serving filled with the user's vegetables, and the default.
    flex_veg: Option<(f64, &'static str)>,
    protein_item: Option<&'static str>,
    /// `{veg}` is replaced with the flexible vegetables.
    steps: &'static [&'static str],
    hints: &'static [(&'static str, &'static str, &'static str)],
}

const TEMPLATES: &[Template] = &[
    Template {
        key: "palak-paneer-bowl",
        name: "Palak Paneer Power Bowl",
        traditional_name: Some("Palak Paneer"),
        description: "Silky garlicky spinach wrapped around golden paneer cubes, spooned over fluffy basmati.",
        cuisine: Cuisine::Indian,
        slots: MAIN,
        prep: 5,
        cook: 15,
        items: &[("paneer", 90.0, G), ("spinach", 120.0, G), ("tomatoes", 60.0, G), ("onion", 40.0, G), ("garlic", 2.0, Piece), ("ginger", 5.0, G), ("ghee", 1.0, Tsp), ("cumin seeds", 0.5, Tsp), ("garam masala", 0.5, Tsp), ("salt", 0.25, Tsp), ("basmati rice", 45.0, G)],
        flex_veg: None,
        protein_item: Some("paneer"),
        steps: &[
            "Rinse the rice and simmer it with twice its volume of water for 12 minutes, then rest covered.",
            "Blanch the spinach for 1 minute, then blend it with the tomatoes, garlic and ginger to a smooth purée.",
            "Warm the ghee, crackle the cumin, soften the onion, then pour in the purée with salt and garam masala.",
            "Fold in the paneer cubes and simmer 3–4 minutes. Serve over the rice.",
        ],
        hints: &[("paneer", "tofu", "Same texture, dairy-free."), ("ghee", "vegetable oil", "Vegan and neutral.")],
    },
    Template {
        key: "masoor-dal-tadka",
        name: "Sunshine Masoor Dal Tadka",
        traditional_name: Some("Dal Tadka"),
        description: "Creamy red lentils with a sizzling cumin-garlic tadka. Cosy, cheap and quietly high in protein.",
        cuisine: Cuisine::Indian,
        slots: MAIN,
        prep: 5,
        cook: 20,
        items: &[("red lentils", 60.0, G), ("tomatoes", 60.0, G), ("onion", 40.0, G), ("garlic", 2.0, Piece), ("turmeric", 0.25, Tsp), ("cumin seeds", 0.5, Tsp), ("vegetable oil", 1.0, Tsp), ("fresh coriander", 5.0, G), ("salt", 0.25, Tsp), ("basmati rice", 40.0, G)],
        flex_veg: Some((50.0, "spinach")),
        protein_item: Some("red lentils"),
        steps: &[
            "Rinse the lentils and rice separately. Start the rice simmering.",
            "Boil the lentils with turmeric, tomatoes and three times their volume of water for 15 minutes until soft, adding {veg} for the last 3 minutes.",
            "Heat the oil, sizzle the cumin, then brown the onion and garlic for the tadka.",
            "Pour the tadka into the dal, salt to taste and finish with coriander. Serve with the rice.",
        ],
        hints: &[("red lentils", "moong dal", "Cooks just as fast."), ("basmati rice", "brown rice", "More fibre; add 15 minutes.")],
    },
    Template {
        key: "chana-masala",
        name: "Chana Masala Speed Run",
        traditional_name: Some("Chana Masala"),
        description: "Punchy chickpeas in a tomato-onion masala, scooped up with warm roti.",
        cuisine: Cuisine::Indian,
        slots: MAIN,
        prep: 5,
        cook: 12,
        items: &[("chickpeas", 150.0, G), ("onion", 50.0, G), ("tomato puree", 80.0, G), ("garlic", 2.0, Piece), ("ginger", 5.0, G), ("garam masala", 1.0, Tsp), ("chili powder", 0.25, Tsp), ("vegetable oil", 2.0, Tsp), ("salt", 0.25, Tsp), ("wheat tortilla", 1.0, Piece)],
        flex_veg: None,
        protein_item: Some("chickpeas"),
        steps: &[
            "Heat the oil and cook the onion until deep golden, about 5 minutes.",
            "Add garlic, ginger, garam masala and chili powder for 30 seconds, then the tomato purée.",
            "Tip in the chickpeas with a splash of water, mash a few, and simmer 5 minutes. Salt to taste.",
            "Warm the roti in a dry pan and serve alongside.",
        ],
        hints: &[("wheat tortilla", "basmati rice", "Gluten-free base.")],
    },
    Template {
        key: "egg-bhurji",
        name: "Egg Bhurji Breakfast Blitz",
        traditional_name: Some("Egg Bhurji"),
        description: "Masala-flecked soft scrambled eggs with tomato and green chili, rolled into a roti.",
        cuisine: Cuisine::Indian,
        slots: MAIN_OR_BREAKFAST,
        prep: 3,
        cook: 7,
        items: &[("eggs", 3.0, Piece), ("onion", 40.0, G), ("tomatoes", 60.0, G), ("green chili", 1.0, Piece), ("turmeric", 0.25, Tsp), ("vegetable oil", 1.0, Tsp), ("fresh coriander", 5.0, G), ("salt", 0.25, Tsp), ("wheat tortilla", 1.0, Piece)],
        flex_veg: None,
        protein_item: Some("eggs"),
        steps: &[
            "Soften the onion and chili in the oil for 2 minutes, then add tomato and turmeric.",
            "Pour in the beaten eggs with salt and stir gently over medium-low heat until just set.",
            "Fold through the coriander and pile into the warmed roti.",
        ],
        hints: &[("eggs", "tofu", "Crumble it for a vegan bhurji.")],
    },
    Template {
        key: "tandoori-chicken-skillet",
        name: "Tandoori-ish Chicken Skillet",
        traditional_name: Some("Tandoori Chicken"),
        description: "Yogurt-marinated chicken seared hard with peppers, smoky and tangy, over basmati.",
        cuisine: Cuisine::Indian,
        slots: MAIN,
        prep: 10,
        cook: 20,
        items: &[("chicken breast", 150.0, G), ("yogurt", 50.0, G), ("garam masala", 1.0, Tsp), ("chili powder", 0.5, Tsp), ("garlic", 2.0, Piece), ("lemon", 0.5, Piece), ("vegetable oil", 1.0, Tsp), ("salt", 0.25, Tsp), ("basmati rice", 50.0, G)],
        flex_veg: Some((80.0, "bell pepper")),
        protein_item: Some("chicken breast"),
        steps: &[
            "Toss bite-size chicken with yogurt, spices, garlic, lemon juice and salt; rest 5 minutes while the rice simmers.",
            "Sear the chicken in hot oil for 6–7 minutes without moving it too much.",
            "Add {veg} and cook 3–4 minutes until charred at the edges.",
            "Serve over the rice with any remaining lemon.",
        ],
        hints: &[("chicken breast", "paneer", "Vegetarian; sear just 3 minutes."), ("yogurt", "greek yogurt", "Thicker marinade, more protein.")],
    },
    Template {
        key: "soya-keema",
        name: "Soya Keema Rocket Fuel",
        traditional_name: Some("Soya Keema Matar"),
        description: "Spiced soy-chunk mince with peas: the vegan protein heavyweight of the kitchen.",
        cuisine: Cuisine::Indian,
        slots: MAIN,
        prep: 5,
        cook: 15,
        items: &[("soy chunks", 40.0, G), ("green peas", 50.0, G), ("onion", 40.0, G), ("tomatoes", 60.0, G), ("ginger", 5.0, G), ("garlic", 2.0, Piece), ("garam masala", 1.0, Tsp), ("vegetable oil", 2.0, Tsp), ("salt", 0.25, Tsp), ("wheat tortilla", 1.0, Piece)],
        flex_veg: None,
        protein_item: Some("soy chunks"),
        steps: &[
            "Soak the soy chunks in hot water for 5 minutes, squeeze dry and pulse to a mince.",
            "Fry onion, ginger and garlic in the oil, then add tomatoes and garam masala until jammy.",
            "Stir in the soy mince and peas with a splash of water; cook 5 minutes. Salt to taste.",
            "Serve with warm roti.",
        ],
        hints: &[("soy chunks", "chickpeas", "Mash them for a soy-free keema.")],
    },
    Template {
        key: "besan-chilla",
        name: "Besan Chilla Flip-Flops",
        traditional_name: Some("Besan Chilla"),
        description: "Crispy chickpea-flour pancakes speckled with onion, tomato and greens.",
        cuisine: Cuisine::Indian,
        slots: MAIN_OR_BREAKFAST,
        prep: 5,
        cook: 10,
        items: &[("chickpea flour", 60.0, G), ("onion", 30.0, G), ("tomatoes", 30.0, G), ("green chili", 1.0, Piece), ("fresh coriander", 5.0, G), ("vegetable oil", 2.0, Tsp), ("turmeric", 0.25, Tsp), ("salt", 0.25, Tsp)],
        flex_veg: Some((30.0, "spinach")),
        protein_item: Some("chickpea flour"),
        steps: &[
            "Whisk the chickpea flour with turmeric, salt and water to a pourable batter.",
            "Stir in finely chopped onion, tomato, chili, coriander and {veg}.",
            "Ladle thin rounds onto an oiled hot pan; cook 2 minutes per side until crisp.",
        ],
        hints: &[("chickpea flour", "rolled oats", "Blend oats to flour; contains gluten unless certified.")],
    },
    Template {
        key: "kachumber-chaat",
        name: "Kachumber Chickpea Chaat",
        traditional_name: Some("Kachumber Salad"),
        description: "A crunchy, lemony, no-cook street-food salad that hits every flavour button.",
        cuisine: Cuisine::Indian,
        slots: MAIN_OR_SNACK,
        prep: 10,
        cook: 0,
        items: &[("chickpeas", 150.0, G), ("onion", 30.0, G), ("tomatoes", 60.0, G), ("cucumber", 60.0, G), ("lemon", 0.5, Piece), ("chili powder", 0.25, Tsp), ("cumin seeds", 0.5, Tsp), ("fresh coriander", 5.0, G), ("salt", 0.25, Tsp)],
        flex_veg: None,
        protein_item: Some("chickpeas"),
        steps: &[
            "Dry-toast the cumin for 30 seconds and crush it.",
            "Dice the onion, tomato and cucumber small.",
            "Toss everything with the chickpeas, lemon juice, chili, salt and coriander. Eat immediately.",
        ],
        hints: &[("chickpeas", "kidney beans", "Same protein, earthier flavour.")],
    },
    Template {
        key: "paneer-tikka-skillet",
        name: "Paneer Tikka Skillet Party",
        traditional_name: Some("Paneer Tikka"),
        description: "Charred tikka-spiced paneer and peppers, no skewers required.",
        cuisine: Cuisine::Indian,
        slots: MAIN,
        prep: 8,
        cook: 10,
        items: &[("paneer", 120.0, G), ("onion", 50.0, G), ("yogurt", 30.0, G), ("garam masala", 1.0, Tsp), ("chili powder", 0.5, Tsp), ("lemon", 0.25, Piece), ("vegetable oil", 1.0, Tsp), ("salt", 0.25, Tsp)],
        flex_veg: Some((80.0, "bell pepper")),
        protein_item: Some("paneer"),
        steps: &[
            "Coat cubed paneer, onion petals and {veg} in yogurt, spices, lemon and salt.",
            "Sear in a very hot oiled skillet without stirring for 3 minutes.",
            "Flip and char the other side for 2–3 minutes. Serve straight from the pan.",
        ],
        hints: &[("paneer", "tofu", "Press it first for a better char.")],
    },
    Template {
        key: "tofu-stir-fry",
        name: "Garlic-Ginger Tofu Tornado",
        traditional_name: Some("Tofu Stir-Fry"),
        description: "Crispy tofu and crunchy veg tossed in a glossy soy-ginger glaze over rice.",
        cuisine: Cuisine::Asian,
        slots: MAIN,
        prep: 7,
        cook: 13,
        items: &[("tofu", 150.0, G), ("broccoli", 80.0, G), ("garlic", 2.0, Piece), ("ginger", 5.0, G), ("soy sauce", 1.0, Tbsp), ("sesame oil", 1.0, Tsp), ("vegetable oil", 1.0, Tsp), ("spring onion", 1.0, Piece), ("basmati rice", 55.0, G)],
        flex_veg: Some((60.0, "carrot")),
        protein_item: Some("tofu"),
        steps: &[
            "Start the rice. Press the tofu dry and cut into cubes.",
            "Fry the tofu in the vegetable oil until golden on most sides, about 6 minutes; set aside.",
            "Stir-fry the broccoli and {veg} with garlic and ginger for 3 minutes.",
            "Return the tofu, add soy sauce and sesame oil, toss, and finish with spring onion over the rice.",
        ],
        hints: &[("soy sauce", "salt", "Use with lemon if avoiding soy or gluten."), ("tofu", "chicken breast", "Cook 6–7 minutes until done.")],
    },
    Template {
        key: "egg-fried-rice",
        name: "Egg Fried Rice Rescue Mission",
        traditional_name: Some("Egg Fried Rice"),
        description: "Smoky wok-style fried rice with ribbons of egg and sweet peas.",
        cuisine: Cuisine::Asian,
        slots: MAIN,
        prep: 5,
        cook: 15,
        items: &[("basmati rice", 60.0, G), ("eggs", 2.0, Piece), ("green peas", 40.0, G), ("spring onion", 1.0, Piece), ("soy sauce", 1.0, Tbsp), ("vegetable oil", 2.0, Tsp), ("garlic", 1.0, Piece)],
        flex_veg: Some((40.0, "carrot")),
        protein_item: Some("eggs"),
        steps: &[
            "Cook the rice and spread it out to steam-dry (or use leftover rice of the same weight cooked).",
            "Scramble the eggs in half the oil until just set; push aside.",
            "Add the rest of the oil, garlic, peas and {veg}; stir-fry 2 minutes.",
            "Add the rice and soy sauce, toss on high heat for 3 minutes, and finish with spring onion.",
        ],
        hints: &[("eggs", "tofu", "Crumbled tofu keeps it vegan.")],
    },
    Template {
        key: "peanut-noodles",
        name: "Slurpy Peanut Noodle Toss",
        traditional_name: Some("Dan Dan Sesame Noodles"),
        description: "Springy noodles in a tangy peanut-lime dressing with crunchy cucumber and edamame.",
        cuisine: Cuisine::Asian,
        slots: MAIN,
        prep: 5,
        cook: 10,
        items: &[("wheat noodles", 70.0, G), ("peanut butter", 1.0, Tbsp), ("soy sauce", 2.0, Tsp), ("lemon", 0.25, Piece), ("cucumber", 60.0, G), ("carrot", 40.0, G), ("edamame", 50.0, G), ("garlic", 1.0, Piece)],
        flex_veg: None,
        protein_item: Some("edamame"),
        steps: &[
            "Boil the noodles with the edamame for the last 3 minutes; drain and rinse cool.",
            "Whisk peanut butter, soy sauce, lime juice, grated garlic and a splash of hot water.",
            "Toss noodles, edamame and cucumber-carrot matchsticks in the dressing.",
        ],
        hints: &[("peanut butter", "tahini", "Peanut-free; contains sesame."), ("wheat noodles", "rice noodles", "Gluten-free.")],
    },
    Template {
        key: "chicken-broccoli-wok",
        name: "Honey-Soy Chicken Wok Hop",
        traditional_name: Some("Chicken & Broccoli Stir-Fry"),
        description: "Juicy chicken and broccoli in a sticky honey-soy glaze. Takeaway vibes, homemade speed.",
        cuisine: Cuisine::Asian,
        slots: MAIN,
        prep: 5,
        cook: 15,
        items: &[("chicken breast", 140.0, G), ("broccoli", 100.0, G), ("garlic", 2.0, Piece), ("ginger", 5.0, G), ("soy sauce", 1.0, Tbsp), ("honey", 1.0, Tsp), ("vegetable oil", 2.0, Tsp), ("basmati rice", 55.0, G)],
        flex_veg: None,
        protein_item: Some("chicken breast"),
        steps: &[
            "Start the rice. Slice the chicken thinly.",
            "Sear the chicken in hot oil for 5 minutes; add garlic and ginger for 30 seconds.",
            "Add broccoli with a splash of water, cover 2 minutes, then add soy sauce and honey and toss until glossy.",
            "Serve over the rice.",
        ],
        hints: &[("chicken breast", "tofu", "Fry tofu first for crispness.")],
    },
    Template {
        key: "coconut-veg-curry",
        name: "Coconut Cloud Veggie Curry",
        traditional_name: Some("Thai Coconut Vegetable Curry"),
        description: "A gentle Thai-style coconut curry bobbing with chickpeas and whatever veg you have.",
        cuisine: Cuisine::Asian,
        slots: MAIN,
        prep: 5,
        cook: 20,
        items: &[("coconut milk", 100.0, Ml), ("chickpeas", 100.0, G), ("garlic", 2.0, Piece), ("ginger", 5.0, G), ("green chili", 1.0, Piece), ("soy sauce", 1.0, Tsp), ("lemon", 0.25, Piece), ("basmati rice", 50.0, G)],
        flex_veg: Some((120.0, "bell pepper")),
        protein_item: Some("chickpeas"),
        steps: &[
            "Start the rice. Sizzle garlic, ginger and chili in a spoon of the coconut milk's thick top.",
            "Add {veg} and cook 3 minutes.",
            "Pour in the remaining coconut milk and the chickpeas; simmer 8–10 minutes.",
            "Season with soy sauce and lime juice. Serve over rice.",
        ],
        hints: &[("coconut milk", "yogurt", "Stir in off the heat; not vegan."), ("chickpeas", "tofu", "Add cubes for the last 5 minutes.")],
    },
    Template {
        key: "greek-chickpea-salad",
        name: "Crunchy Greek Chickpea Salad",
        traditional_name: Some("Greek Chickpea Salad"),
        description: "Big, briny, lemony and done in ten minutes, with chickpeas for staying power.",
        cuisine: Cuisine::Mediterranean,
        slots: MAIN_OR_SNACK,
        prep: 10,
        cook: 0,
        items: &[("chickpeas", 120.0, G), ("cucumber", 80.0, G), ("tomatoes", 80.0, G), ("onion", 20.0, G), ("feta", 30.0, G), ("olive oil", 1.0, Tbsp), ("lemon", 0.5, Piece), ("dried oregano", 0.5, Tsp), ("salt", 0.25, Tsp)],
        flex_veg: None,
        protein_item: Some("chickpeas"),
        steps: &[
            "Chop the cucumber, tomatoes and onion into chunky pieces.",
            "Whisk olive oil, lemon juice, oregano and salt.",
            "Toss with the chickpeas and crumble the feta over the top.",
        ],
        hints: &[("feta", "avocado", "Creamy and dairy-free.")],
    },
    Template {
        key: "shakshuka",
        name: "Shakshuka Sunrise Skillet",
        traditional_name: Some("Shakshuka"),
        description: "Eggs poached in a spiced pepper-tomato sauce, with toast for dunking.",
        cuisine: Cuisine::Mediterranean,
        slots: MAIN_OR_BREAKFAST,
        prep: 5,
        cook: 20,
        items: &[("eggs", 2.0, Piece), ("tomato puree", 150.0, G), ("onion", 40.0, G), ("garlic", 2.0, Piece), ("chili powder", 0.5, Tsp), ("cumin seeds", 0.5, Tsp), ("olive oil", 2.0, Tsp), ("salt", 0.25, Tsp), ("whole wheat bread", 1.0, Piece)],
        flex_veg: Some((60.0, "bell pepper")),
        protein_item: Some("eggs"),
        steps: &[
            "Soften the onion and {veg} in olive oil for 5 minutes; add garlic, cumin and chili.",
            "Pour in the tomato purée with salt and simmer 6–8 minutes until thick.",
            "Make wells, crack in the eggs, cover and cook 5–6 minutes until the whites set.",
            "Serve with toasted bread.",
        ],
        hints: &[("whole wheat bread", "basmati rice", "Gluten-free base.")],
    },
    Template {
        key: "lemony-quinoa-bowl",
        name: "Lemony Quinoa Herb Bowl",
        traditional_name: Some("Mediterranean Grain Bowl"),
        description: "Fluffy quinoa, chickpeas and crunchy veg in a bright mint-lemon dressing.",
        cuisine: Cuisine::Mediterranean,
        slots: MAIN,
        prep: 5,
        cook: 15,
        items: &[("quinoa", 60.0, G), ("chickpeas", 80.0, G), ("cucumber", 60.0, G), ("tomatoes", 60.0, G), ("fresh mint", 5.0, G), ("lemon", 0.5, Piece), ("olive oil", 2.0, Tsp), ("salt", 0.25, Tsp)],
        flex_veg: Some((60.0, "bell pepper")),
        protein_item: Some("chickpeas"),
        steps: &[
            "Rinse the quinoa and simmer in double its volume of water for 12 minutes; fluff and cool slightly.",
            "Chop the cucumber, tomatoes, {veg} and mint.",
            "Whisk lemon juice, olive oil and salt; toss everything together with the chickpeas.",
        ],
        hints: &[("quinoa", "couscous", "Faster: just soak 5 minutes. Contains gluten.")],
    },
    Template {
        key: "garlic-salmon-greens",
        name: "Garlic-Lemon Salmon & Greens",
        traditional_name: Some("Pan-Seared Salmon"),
        description: "Crisp-skinned salmon, wilted garlicky spinach and roasted sweet potato.",
        cuisine: Cuisine::Mediterranean,
        slots: MAIN,
        prep: 5,
        cook: 20,
        items: &[("salmon", 140.0, G), ("spinach", 80.0, G), ("sweet potato", 120.0, G), ("garlic", 2.0, Piece), ("lemon", 0.5, Piece), ("olive oil", 1.0, Tsp), ("salt", 0.25, Tsp), ("black pepper", 0.25, Tsp)],
        flex_veg: None,
        protein_item: Some("salmon"),
        steps: &[
            "Cube the sweet potato and pan-roast in half the oil, covered, for 12 minutes.",
            "Season the salmon and sear skin-side down for 4 minutes, flip for 2.",
            "Wilt the spinach with garlic in the remaining oil; squeeze lemon over everything.",
        ],
        hints: &[("salmon", "tofu", "Sear firm slices instead.")],
    },
    Template {
        key: "spinach-feta-pasta",
        name: "Spinach-Feta Pasta Swirl",
        traditional_name: Some("Feta & Spinach Pasta"),
        description: "Pasta tangled in a jammy tomato, spinach and salty feta sauce.",
        cuisine: Cuisine::Mediterranean,
        slots: MAIN,
        prep: 5,
        cook: 15,
        items: &[("pasta", 75.0, G), ("spinach", 80.0, G), ("feta", 30.0, G), ("tomatoes", 80.0, G), ("garlic", 2.0, Piece), ("olive oil", 2.0, Tsp), ("black pepper", 0.25, Tsp), ("salt", 0.25, Tsp)],
        flex_veg: None,
        protein_item: Some("feta"),
        steps: &[
            "Boil the pasta in salted water.",
            "Meanwhile soften garlic and chopped tomatoes in olive oil until saucy, about 5 minutes.",
            "Stir in spinach to wilt, then the drained pasta with a splash of pasta water.",
            "Crumble in the feta and finish with black pepper.",
        ],
        hints: &[("pasta", "quinoa", "Gluten-free and higher in protein.")],
    },
    Template {
        key: "hummus-wrap",
        name: "Hummus Veggie Wrap Rocket",
        traditional_name: Some("Mediterranean Hummus Wrap"),
        description: "A crunchy, creamy, ten-minute wrap loaded with raw veg and hummus.",
        cuisine: Cuisine::Mediterranean,
        slots: MAIN_OR_SNACK,
        prep: 10,
        cook: 0,
        items: &[("wheat tortilla", 2.0, Piece), ("hummus", 50.0, G), ("cucumber", 50.0, G), ("carrot", 40.0, G), ("lettuce", 20.0, G), ("tomatoes", 40.0, G)],
        flex_veg: Some((40.0, "bell pepper")),
        protein_item: Some("hummus"),
        steps: &[
            "Warm the tortillas for a few seconds in a dry pan.",
            "Spread with hummus and layer lettuce, tomato, cucumber, carrot and {veg}.",
            "Roll tightly, slice in half and eat.",
        ],
        hints: &[("hummus", "greek yogurt", "Sesame-free; not vegan.")],
    },
    // ---------- breakfast ----------
    Template {
        key: "overnight-oats",
        name: "Banana Chia Overnight Oats",
        traditional_name: Some("Overnight Oats"),
        description: "Creamy oats soaked overnight with chia and milk, topped with banana. Zero morning effort.",
        cuisine: Cuisine::Continental,
        slots: BREAKFAST,
        prep: 5,
        cook: 0,
        items: &[("rolled oats", 50.0, G), ("milk", 150.0, Ml), ("chia seeds", 10.0, G), ("banana", 0.5, Piece), ("honey", 1.0, Tsp)],
        flex_veg: None,
        protein_item: Some("milk"),
        steps: &[
            "Stir the oats, milk, chia seeds and honey together in a jar.",
            "Cover and chill overnight, or for at least 4 hours.",
            "Loosen with a splash of milk and top with the sliced banana.",
        ],
        hints: &[("milk", "greek yogurt", "Thicker and higher in protein.")],
    },
    Template {
        key: "masala-oats",
        name: "Masala Oats Upma Bowl",
        traditional_name: Some("Oats Upma"),
        description: "Toasted oats cooked upma-style with mustard seeds, peas and tomato. Savoury, warm and fast.",
        cuisine: Cuisine::Indian,
        slots: BREAKFAST,
        prep: 4,
        cook: 8,
        items: &[("rolled oats", 50.0, G), ("onion", 30.0, G), ("tomatoes", 40.0, G), ("green peas", 30.0, G), ("green chili", 0.5, Piece), ("mustard seeds", 0.25, Tsp), ("turmeric", 0.25, Tsp), ("vegetable oil", 1.0, Tsp), ("salt", 0.25, Tsp)],
        flex_veg: Some((40.0, "carrot")),
        protein_item: Some("green peas"),
        steps: &[
            "Dry-roast the oats for 2 minutes and set aside.",
            "Heat the oil, crackle the mustard seeds, then soften the onion, chili and {veg} for 3 minutes.",
            "Add tomatoes, peas, turmeric and salt, then the oats with about 200 ml water per serving.",
            "Stir 2–3 minutes until thick and fluffy.",
        ],
        hints: &[("mustard seeds", "cumin seeds", "Mustard-free tempering.")],
    },
    Template {
        key: "pb-banana-toast",
        name: "Peanut Butter Banana Toast",
        traditional_name: None,
        description: "Crisp wholewheat toast, a generous peanut butter layer and sliced banana.",
        cuisine: Cuisine::Continental,
        slots: BREAKFAST,
        prep: 3,
        cook: 2,
        items: &[("whole wheat bread", 2.0, Piece), ("peanut butter", 20.0, G), ("banana", 0.5, Piece)],
        flex_veg: None,
        protein_item: Some("peanut butter"),
        steps: &["Toast the bread until crisp.", "Spread with the peanut butter.", "Top with the sliced banana."],
        hints: &[("peanut butter", "hummus", "Peanut-free and savoury.")],
    },
    Template {
        key: "yogurt-parfait",
        name: "Greek Yogurt Crunch Parfait",
        traditional_name: None,
        description: "Thick strained yogurt layered with toasted oats, apple and almonds, finished with honey.",
        cuisine: Cuisine::Mediterranean,
        slots: BREAKFAST,
        prep: 5,
        cook: 2,
        items: &[("greek yogurt", 200.0, G), ("rolled oats", 25.0, G), ("almonds", 10.0, G), ("apple", 0.5, Piece), ("honey", 1.0, Tsp)],
        flex_veg: None,
        protein_item: Some("greek yogurt"),
        steps: &[
            "Toast the oats in a dry pan for 2 minutes until fragrant.",
            "Dice the apple and roughly chop the almonds.",
            "Layer yogurt, oats, apple and almonds in a glass and drizzle with honey.",
        ],
        hints: &[("almonds", "chia seeds", "Nut-free crunch.")],
    },
    Template {
        key: "moong-chilla",
        name: "Moong Dal Chilla Stack",
        traditional_name: Some("Moong Dal Chilla"),
        description: "Thin, golden lentil pancakes with ginger, chili and greens. High-protein and naturally vegan.",
        cuisine: Cuisine::Indian,
        slots: BREAKFAST,
        prep: 10,
        cook: 10,
        items: &[("moong dal", 50.0, G), ("onion", 25.0, G), ("tomatoes", 25.0, G), ("ginger", 3.0, G), ("green chili", 0.5, Piece), ("fresh coriander", 5.0, G), ("vegetable oil", 2.0, Tsp), ("salt", 0.25, Tsp)],
        flex_veg: Some((30.0, "spinach")),
        protein_item: Some("moong dal"),
        steps: &[
            "Soak the moong dal for 4 hours or overnight, then blend with ginger, chili, salt and a little water to a pourable batter.",
            "Stir in finely chopped onion, tomato, coriander and {veg}.",
            "Spread ladlefuls thinly on an oiled hot pan and cook 2 minutes per side until golden.",
        ],
        hints: &[("moong dal", "chickpea flour", "No soaking needed.")],
    },
    Template {
        key: "paneer-bhurji-toast",
        name: "Paneer Bhurji on Toast",
        traditional_name: Some("Paneer Bhurji"),
        description: "Crumbled paneer scrambled with onion, tomato and turmeric, piled on wholewheat toast.",
        cuisine: Cuisine::Indian,
        slots: BREAKFAST,
        prep: 5,
        cook: 8,
        items: &[("paneer", 80.0, G), ("onion", 30.0, G), ("tomatoes", 40.0, G), ("green chili", 0.5, Piece), ("turmeric", 0.25, Tsp), ("ghee", 1.0, Tsp), ("fresh coriander", 5.0, G), ("salt", 0.25, Tsp), ("whole wheat bread", 1.0, Piece)],
        flex_veg: None,
        protein_item: Some("paneer"),
        steps: &[
            "Warm the ghee and soften the onion and chili for 2 minutes.",
            "Add the tomato, turmeric and salt and cook until jammy.",
            "Crumble in the paneer, stir for 2 minutes and finish with coriander.",
            "Pile onto the toasted bread.",
        ],
        hints: &[("paneer", "tofu", "Dairy-free scramble.")],
    },
    Template {
        key: "tofu-scramble",
        name: "Turmeric Tofu Scramble Toast",
        traditional_name: None,
        description: "Golden crumbled tofu with tomato and greens on toast: a vegan take on scrambled eggs.",
        cuisine: Cuisine::Continental,
        slots: BREAKFAST,
        prep: 5,
        cook: 8,
        items: &[("tofu", 150.0, G), ("onion", 30.0, G), ("tomatoes", 40.0, G), ("turmeric", 0.25, Tsp), ("black pepper", 0.25, Tsp), ("vegetable oil", 1.0, Tsp), ("salt", 0.25, Tsp), ("whole wheat bread", 1.0, Piece)],
        flex_veg: Some((40.0, "spinach")),
        protein_item: Some("tofu"),
        steps: &[
            "Crumble the tofu with your fingers.",
            "Soften the onion in the oil, add the tomato and {veg}, then the tofu, turmeric, pepper and salt.",
            "Cook 4 minutes until hot and golden, and serve on the toast.",
        ],
        hints: &[("tofu", "paneer", "Vegetarian, richer.")],
    },
    Template {
        key: "spinach-omelette",
        name: "Spinach & Mushroom Omelette",
        traditional_name: Some("Omelette"),
        description: "A soft three-egg omelette folded around garlicky mushrooms, spinach and a little cheddar.",
        cuisine: Cuisine::Continental,
        slots: BREAKFAST,
        prep: 4,
        cook: 6,
        items: &[("eggs", 3.0, Piece), ("spinach", 40.0, G), ("mushrooms", 50.0, G), ("onion", 20.0, G), ("cheddar", 15.0, G), ("butter", 1.0, Tsp), ("black pepper", 0.25, Tsp), ("salt", 0.25, Tsp), ("whole wheat bread", 1.0, Piece)],
        flex_veg: None,
        protein_item: Some("eggs"),
        steps: &[
            "Sauté the onion and mushrooms in the butter for 3 minutes, then wilt in the spinach.",
            "Pour over the beaten eggs with salt and pepper and cook gently until almost set.",
            "Scatter the cheddar, fold and serve with toast.",
        ],
        hints: &[("cheddar", "feta", "Tangier and a little lighter.")],
    },
    // ---------- evening / pre-workout snacks ----------
    Template {
        key: "chili-lime-edamame",
        name: "Chilli-Lime Edamame",
        traditional_name: None,
        description: "Hot edamame tossed with chili, salt and lemon. Plant protein in five minutes.",
        cuisine: Cuisine::Asian,
        slots: SNACK,
        prep: 2,
        cook: 5,
        items: &[("edamame", 120.0, G), ("lemon", 0.25, Piece), ("chili powder", 0.25, Tsp), ("salt", 0.125, Tsp)],
        flex_veg: None,
        protein_item: Some("edamame"),
        steps: &["Boil the edamame for 4 minutes, then drain well.", "Toss with chili powder, salt and a squeeze of lemon.", "Eat warm."],
        hints: &[("edamame", "chickpeas", "Soy-free; warm them in a pan instead.")],
    },
    Template {
        key: "apple-pb",
        name: "Apple Slices & Peanut Butter",
        traditional_name: None,
        description: "Crisp apple wedges with a peanut butter dip: quick carbs plus protein before training.",
        cuisine: Cuisine::Continental,
        slots: SNACK,
        prep: 3,
        cook: 0,
        items: &[("apple", 1.0, Piece), ("peanut butter", 20.0, G), ("lemon", 0.125, Piece)],
        flex_veg: None,
        protein_item: Some("peanut butter"),
        steps: &["Core the apple and cut it into thick slices.", "Squeeze lemon over the slices so they don't brown.", "Serve with the peanut butter for dipping."],
        hints: &[("peanut butter", "greek yogurt", "Peanut-free dip.")],
    },
    Template {
        key: "peanut-chaat",
        name: "Masala Peanut Chaat",
        traditional_name: Some("Peanut Chaat"),
        description: "Roasted peanuts with onion, tomato and cucumber, lifted with lemon and chili.",
        cuisine: Cuisine::Indian,
        slots: SNACK,
        prep: 8,
        cook: 3,
        items: &[("peanuts", 30.0, G), ("onion", 20.0, G), ("tomatoes", 30.0, G), ("cucumber", 30.0, G), ("lemon", 0.25, Piece), ("chili powder", 0.25, Tsp), ("fresh coriander", 3.0, G), ("salt", 0.125, Tsp)],
        flex_veg: None,
        protein_item: Some("peanuts"),
        steps: &[
            "Dry-roast the peanuts for 3 minutes until fragrant.",
            "Finely chop the onion, tomato, cucumber and coriander.",
            "Toss everything with lemon juice, chili powder and salt.",
        ],
        hints: &[("peanuts", "chickpeas", "Peanut-free chaat.")],
    },
    Template {
        key: "banana-pb-smoothie",
        name: "Banana Peanut Power Smoothie",
        traditional_name: None,
        description: "Milk, banana, oats and peanut butter blended thick: an easy pre-workout fuel-up.",
        cuisine: Cuisine::Continental,
        slots: SNACK,
        prep: 5,
        cook: 0,
        items: &[("milk", 250.0, Ml), ("banana", 1.0, Piece), ("peanut butter", 15.0, G), ("rolled oats", 20.0, G)],
        flex_veg: None,
        protein_item: Some("milk"),
        steps: &["Add the milk, banana, peanut butter and oats to a blender.", "Blend for 45 seconds until completely smooth.", "Drink within an hour of training."],
        hints: &[("milk", "greek yogurt", "Thicker and higher in protein; thin with water.")],
    },
    Template {
        key: "hummus-veg-sticks",
        name: "Hummus & Crunchy Veg Sticks",
        traditional_name: None,
        description: "Carrot, cucumber and pepper batons with a bowl of creamy hummus.",
        cuisine: Cuisine::Mediterranean,
        slots: SNACK,
        prep: 5,
        cook: 0,
        items: &[("hummus", 60.0, G), ("carrot", 60.0, G), ("cucumber", 60.0, G), ("bell pepper", 40.0, G)],
        flex_veg: None,
        protein_item: Some("hummus"),
        steps: &["Cut the carrot, cucumber and pepper into sticks.", "Spoon the hummus into a small bowl.", "Dip and eat."],
        hints: &[("hummus", "greek yogurt", "Sesame-free dip; not vegan.")],
    },
    Template {
        key: "honey-walnut-yogurt",
        name: "Honey-Walnut Yogurt Cup",
        traditional_name: None,
        description: "Strained yogurt with walnuts, chia and a drizzle of honey. High protein, ready in a minute.",
        cuisine: Cuisine::Mediterranean,
        slots: SNACK,
        prep: 3,
        cook: 0,
        items: &[("greek yogurt", 170.0, G), ("walnuts", 10.0, G), ("chia seeds", 5.0, G), ("honey", 1.0, Tsp)],
        flex_veg: None,
        protein_item: Some("greek yogurt"),
        steps: &["Spoon the yogurt into a bowl.", "Scatter over the chopped walnuts and chia seeds.", "Drizzle with honey."],
        hints: &[("walnuts", "chia seeds", "Nut-free crunch.")],
    },
    Template {
        key: "egg-chaat",
        name: "Masala Boiled Egg Chaat",
        traditional_name: Some("Anda Chaat"),
        description: "Halved boiled eggs under a confetti of onion, tomato and coriander with chili and lemon.",
        cuisine: Cuisine::Indian,
        slots: SNACK,
        prep: 3,
        cook: 10,
        items: &[("eggs", 2.0, Piece), ("onion", 15.0, G), ("tomatoes", 20.0, G), ("lemon", 0.25, Piece), ("chili powder", 0.25, Tsp), ("fresh coriander", 3.0, G), ("salt", 0.125, Tsp)],
        flex_veg: None,
        protein_item: Some("eggs"),
        steps: &[
            "Boil the eggs for 9 minutes, cool in cold water and peel.",
            "Halve them and scatter with finely chopped onion, tomato and coriander.",
            "Season with chili powder, salt and a squeeze of lemon.",
        ],
        hints: &[("eggs", "paneer", "Egg-free; cube and pan-sear it.")],
    },
    Template {
        key: "paneer-tikka-bites",
        name: "Paneer Tikka Bites",
        traditional_name: Some("Paneer Tikka"),
        description: "Yogurt-spiced paneer and pepper cubes seared until charred, served on toothpicks.",
        cuisine: Cuisine::Indian,
        slots: SNACK,
        prep: 5,
        cook: 6,
        items: &[("paneer", 70.0, G), ("yogurt", 20.0, G), ("garam masala", 0.5, Tsp), ("chili powder", 0.25, Tsp), ("lemon", 0.125, Piece), ("vegetable oil", 1.0, Tsp), ("salt", 0.125, Tsp)],
        flex_veg: Some((40.0, "bell pepper")),
        protein_item: Some("paneer"),
        steps: &[
            "Toss the paneer cubes and {veg} with yogurt, spices, lemon and salt.",
            "Sear in the hot oil for 2 minutes per side until charred at the edges.",
            "Serve hot on toothpicks.",
        ],
        hints: &[("paneer", "tofu", "Dairy-free; press it dry first.")],
    },
];

fn fnv(s: &str, seed: u64) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325 ^ seed.wrapping_mul(0x100000001b3);
    for b in s.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

pub struct DemoGenerator {
    db: Arc<dyn NutritionSource>,
}

impl DemoGenerator {
    pub fn new(db: Arc<dyn NutritionSource>) -> Self {
        Self { db }
    }

    fn safe(&self, name: &str, ex: &ExclusionSet, ctx: &GenerationContext) -> bool {
        let Some(r) = self.db.lookup(name) else { return false };
        r.allows_diet(ctx.prefs.diet.as_class()) && !matches!(check_ingredient(name, self.db.as_ref(), ex), IngredientSafety::Violates(_))
    }

    fn user_has(&self, ctx: &GenerationContext, item: &str) -> bool {
        let Some(rec) = self.db.lookup(item) else { return false };
        ctx.prefs.ingredients.iter().any(|u| self.db.lookup(u).is_some_and(|r| r.name == rec.name))
    }

    /// Up to two of the user's vegetables not already in the template.
    fn flex_choice(&self, t: &Template, ctx: &GenerationContext, ex: &ExclusionSet) -> Option<Vec<String>> {
        let (_, default) = t.flex_veg?;
        let in_template = |n: &str| t.items.iter().any(|(i, _, _)| self.db.lookup(i).map(|r| r.name.as_str()) == Some(n));
        let mut picks: Vec<String> = ctx
            .prefs
            .ingredients
            .iter()
            .filter_map(|u| self.db.lookup(u))
            .filter(|r| r.category == Category::Vegetable && !in_template(&r.name))
            .map(|r| r.name.clone())
            .filter(|n| self.safe(n, ex, ctx))
            .collect();
        picks.dedup();
        picks.truncate(2);
        if picks.is_empty() && self.safe(default, ex, ctx) {
            picks.push(default.to_string());
        }
        Some(picks)
    }

    fn fits_slot(t: &Template, ctx: &GenerationContext) -> bool {
        match &ctx.meal_plan {
            Some(plan) => t.slots.contains(&plan.slot),
            // Classic menus are main meals.
            None => t.slots.contains(&Lunch) || t.slots.contains(&Dinner),
        }
    }

    fn eligible(&self, t: &Template, ctx: &GenerationContext, ex: &ExclusionSet, slack: u32) -> bool {
        let avoid = ctx.avoid_recipe_names.iter().any(|n| n.eq_ignore_ascii_case(t.name));
        !avoid
            && Self::fits_slot(t, ctx)
            && t.prep + t.cook <= ctx.prefs.max_cook_minutes + slack
            && t.items.iter().all(|(n, _, _)| self.safe(n, ex, ctx))
    }

    fn score(&self, t: &Template, ctx: &GenerationContext) -> i64 {
        let p = &ctx.prefs;
        let matched = t.items.iter().filter(|(n, _, _)| self.user_has(ctx, n)).count() as i64;
        let mut s = matched * 12;
        if p.effective_cuisines().contains(&t.cuisine) {
            s += 20;
        }
        if t.protein_item.is_some_and(|main| !self.user_has(ctx, main)) {
            s -= 15;
        }
        if t.prep + t.cook <= p.max_cook_minutes {
            s += 10;
        }
        let per: Vec<QuantifiedIngredient> =
            t.items.iter().map(|(n, q, u)| QuantifiedIngredient { name: n.to_string(), quantity: *q, unit: *u }).collect();
        let m = calculate(&per, 1, self.db.as_ref()).per_serving;
        let protein_first =
            p.goal == HealthGoal::HighProtein || p.targets.priority == TargetPriority::Protein || p.diet == DietPreference::HighProteinVeg;
        if m.calories > 0.0 && protein_first {
            s += (m.protein_g / m.calories * 100.0 * 2.0) as i64;
        }
        if p.goal == HealthGoal::UseItUp {
            s += matched * 6;
        }
        s + (fnv(t.key, ctx.variation) % 9) as i64
    }

    fn pick(&self, ctx: &GenerationContext, count: usize) -> Vec<&'static Template> {
        let ex = ExclusionSet::new(&ctx.prefs.allergies, &ctx.prefs.avoid);
        let mut chosen: Vec<&'static Template> = Vec::new();
        for slack in [0, 10] {
            let mut pool: Vec<(&'static Template, i64)> = TEMPLATES
                .iter()
                .filter(|t| !chosen.iter().any(|c| c.key == t.key))
                .filter(|t| self.eligible(t, ctx, &ex, slack))
                .map(|t| (t, self.score(t, ctx)))
                .collect();
            pool.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.key.cmp(b.0.key)));
            chosen.extend(pool.into_iter().map(|(t, _)| t).take(count - chosen.len()));
            if chosen.len() >= count {
                break;
            }
        }
        chosen
    }

    fn build(&self, t: &Template, ctx: &GenerationContext) -> DraftRecipe {
        let p = &ctx.prefs;
        let ex = ExclusionSet::new(&p.allergies, &p.avoid);
        let flex = self.flex_choice(t, ctx, &ex).unwrap_or_default();

        let mut per: Vec<QuantifiedIngredient> =
            t.items.iter().map(|(n, q, u)| QuantifiedIngredient { name: n.to_string(), quantity: *q, unit: *u }).collect();
        if let Some((grams, _)) = t.flex_veg {
            for v in &flex {
                per.push(QuantifiedIngredient { name: v.clone(), quantity: grams / flex.len() as f64, unit: G });
            }
        }

        // Portion toward the calorie target, then nudge the main protein.
        let base = calculate(&per, 1, self.db.as_ref()).per_serving;
        let factor = if base.calories > 0.0 { (p.targets.calories / base.calories).clamp(0.7, 1.4) } else { 1.0 };
        for l in &mut per {
            l.quantity *= factor;
        }
        if let Some(main) = t.protein_item {
            let now = calculate(&per, 1, self.db.as_ref()).per_serving;
            let wants_protein =
                p.goal == HealthGoal::HighProtein || p.diet == DietPreference::HighProteinVeg || p.targets.priority != TargetPriority::Calories;
            if wants_protein && now.protein_g < p.targets.protein_g
                && let Some(l) = per.iter_mut().find(|l| l.name == main) {
                    let record_protein = self
                        .db
                        .lookup(main)
                        .and_then(|r| crate::nutrition::units::to_grams(l.quantity, l.unit, r).ok().map(|g| r.per_100g.protein_g * g / 100.0))
                        .unwrap_or(0.0);
                    if record_protein > 0.0 {
                        let needed = p.targets.protein_g - now.protein_g;
                        let boost = ((record_protein + needed) / record_protein).clamp(1.0, 1.6);
                        l.quantity *= boost;
                    }
                }
        }

        let servings = p.servings.max(1) as f64;
        let ingredients: Vec<DraftIngredient> = per
            .iter()
            .map(|l| DraftIngredient { name: l.name.clone(), quantity: round_quantity(l.quantity * servings, l.unit), unit: l.unit })
            .collect();

        let veg_text = if flex.is_empty() { "your vegetables".to_string() } else { flex.join(" and ") };
        let steps = t.steps.iter().map(|s| s.replace("{veg}", &veg_text)).collect();

        let used: Vec<String> = ingredients.iter().filter(|i| self.user_has(ctx, &i.name)).map(|i| i.name.clone()).collect();
        let mut reasons = Vec::new();
        if !used.is_empty() {
            reasons.push(format!("Uses your {}.", used.join(", ")));
        }
        reasons.push(format!("Ready in about {} minutes.", t.prep + t.cook));
        reasons.push(format!("Portions sized toward ~{:.0} kcal per serving.", p.targets.calories));
        match p.goal {
            HealthGoal::HighProtein => reasons.push(format!("Built around {} for protein.", t.protein_item.unwrap_or("the main ingredient"))),
            HealthGoal::WeightManagement => reasons.push("Lots of volume from vegetables for the calories.".into()),
            HealthGoal::UseItUp => reasons.push("Prioritises what you already have.".into()),
            HealthGoal::Balanced | HealthGoal::Custom => {}
        }
        if let Some(plan) = &ctx.meal_plan
            && let Some(share) = plan.share {
                reasons.push(format!("Sized as your {} ({:.0}% of the day).", plan.slot.label().to_lowercase(), share * 100.0));
            }

        DraftRecipe {
            name: t.name.to_string(),
            traditional_name: t.traditional_name.map(|s| s.to_string()),
            description: t.description.to_string(),
            cuisine: match t.cuisine {
                Cuisine::Indian => "Indian",
                Cuisine::Asian => "Asian",
                Cuisine::Mediterranean => "Mediterranean",
                Cuisine::Continental => "Continental",
                Cuisine::Surprise => "Fusion",
            }
            .to_string(),
            servings: p.servings,
            prep_minutes: t.prep,
            cook_minutes: t.cook,
            ingredients,
            steps,
            match_reasons: reasons,
            substitutions: t
                .hints
                .iter()
                .map(|(i, a, n)| SubstitutionHint { ingredient: i.to_string(), alternative: a.to_string(), note: n.to_string() })
                .collect(),
            model_calories_per_serving: None,
        }
    }
}

#[async_trait]
impl RecipeGenerator for DemoGenerator {
    fn source(&self) -> GenerationSource {
        GenerationSource { mode: GenerationMode::Demo, provider: "demo".into(), model: "bitewise-templates".into() }
    }

    async fn generate_menu(&self, ctx: &GenerationContext, count: usize) -> Result<Vec<DraftRecipe>, GenerationError> {
        Ok(self.pick(ctx, count).into_iter().map(|t| self.build(t, ctx)).collect())
    }

    async fn regenerate_recipe(&self, ctx: &GenerationContext) -> Result<DraftRecipe, GenerationError> {
        self.pick(ctx, 1)
            .first()
            .map(|t| self.build(t, ctx))
            .ok_or_else(|| GenerationError::InvalidResponse("no demo recipe fits these constraints".into()))
    }

    async fn suggest_substitutions(
        &self,
        ctx: &GenerationContext,
        recipe: &Recipe,
        ingredient: &str,
    ) -> Result<Vec<DraftSubstitute>, GenerationError> {
        let Some(line) = recipe.ingredients.iter().find(|i| i.name.eq_ignore_ascii_case(ingredient)) else {
            return Ok(Vec::new());
        };
        let names: Vec<String> = recipe.ingredients.iter().map(|i| i.name.clone()).collect();
        let ex = ExclusionSet::new(&ctx.prefs.allergies, &ctx.prefs.avoid);
        Ok(dataset_candidates(
            self.db.as_ref(),
            &CandidateQuery {
                ingredient: &line.name,
                quantity: line.quantity,
                unit: line.unit,
                user_ingredients: &ctx.prefs.ingredients,
                recipe_ingredients: &names,
                exclusions: &ex,
                diet: ctx.prefs.diet.as_class(),
                limit: 4,
            },
        ))
    }
}

/// Names of all demo templates (used by tests and diagnostics).
pub fn template_names() -> Vec<&'static str> {
    TEMPLATES.iter().map(|t| t.name).collect()
}

/// Names of the demo templates that suit `slot`.
pub fn template_names_for(slot: MealSlot) -> Vec<&'static str> {
    TEMPLATES.iter().filter(|t| t.slots.contains(&slot)).map(|t| t.name).collect()
}
