Variation seed: {{variation}} (use it to vary choices).

Plan the menu only: for EACH slot in WEEK.slots, choose exactly {{days}} established dishes, one per day in the order of WEEK.days. For each dish return its standard common name and its main_protein: the single ingredient that provides most of the dish's protein, as a plain ingredient name (e.g. "paneer", "chickpeas", "moong dal", "eggs", "chicken"), or "none" if the dish has no meaningful protein source.

Rules, in priority order:
1. Respect diet, allergies, avoid and max_cook_minutes.
2. Every dish name across the whole week is different.
3. Variety: a main protein appears at most once per day and at most {{max_per_week}} times across the whole week. Rotate through several protein sources that fit the diet; do not lean on one ingredient just because it is on hand.
4. Pantry: prefer ingredients_on_hand, but a balanced, varied week matters more than using every listed item every day. Reuse vegetables, herbs and aromatics across days to limit waste; never reuse the main protein for that.
5. Each dish suits its slot, and its usual portion can reasonably reach that slot's target_per_serving.
6. Rotate through the requested cuisines.

Return an object with a `slots` array of {slot, dishes}, where each dish is {name, main_protein}.
