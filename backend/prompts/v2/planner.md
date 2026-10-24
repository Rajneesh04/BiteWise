Variation seed: {{variation}} (use it to vary choices).

Plan the menu only: for EACH slot in WEEK.slots, choose exactly {{days}} established dishes, one per day in the order of WEEK.days. Return dish names only, using each dish's standard common name, plus the dish's main_protein (the ingredient that provides most of its protein, or "none"). Rules: every name across the whole week is different; each dish suits its slot and its usual portion can reasonably reach that slot's target_per_serving; dishes are built mainly from ingredients_on_hand and respect diet, allergies, avoid and max_cook_minutes; rotate through the requested cuisines; reuse fresh ingredients across days to limit waste.

Return an object with a `slots` array of {slot, dishes}, where each dish is {name, main_protein}.
