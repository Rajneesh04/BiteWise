# MenuGoblin dish catalog — authoring spec

The catalog is `backend/data/dishes.jsonl`: one dish per line, JSON Lines, UTF-8, compiled into the backend. Edit it directly, then run
`python3 -I backend/data/dishes/validate.py backend/data/dishes.jsonl` and `cargo test --test catalog`. Every line is one JSON object:

```json
{"name":"Kanda Poha","aliases":["Poha","Pohe"],"slots":["breakfast","snack"],"cuisine":"indian","region":"maharashtrian","diet":"vegan","main_protein":"none","kind":"meal","serve_with":"","minutes":20,"advance_prep":null,"key_ingredients":["flattened rice","onion","peanuts","green chili","curry leaves","mustard seeds","turmeric","lemon"]}
```

## Fields

| Field | Rules |
|---|---|
| `name` | The dish's standard, widely used name in India, Title Case (e.g. "Dal Tadka", "Paneer Butter Masala", "Veg Hakka Noodles"). No brand names, no invented or decorative titles, max 6 words. |
| `aliases` | 0–4 other common names or spellings ("Rajma Chawal" → ["Rajma Rice"]). Can be `[]`. |
| `slots` | Non-empty subset of `breakfast`, `lunch`, `snack`, `dinner` — where people in India actually eat it. |
| `cuisine` | One of `indian`, `asian`, `mediterranean`, `continental`. Italian, American, Mexican, British, general Western → `continental`. Greek, Middle Eastern, Lebanese → `mediterranean`. Indo-Chinese, Thai, Tibetan, Burmese, Japanese, Korean → `asian`. |
| `region` | One lowercase word or hyphenated phrase: e.g. `punjabi`, `north-indian`, `mughlai`, `rajasthani`, `gujarati`, `maharashtrian`, `goan`, `bengali`, `odia`, `bihari`, `assamese`, `northeast`, `south-indian`, `tamil`, `kerala`, `karnataka`, `andhra`, `hyderabadi`, `chettinad`, `pan-indian`, `indo-chinese`, `tibetan`, `thai`, `burmese`, `japanese`, `korean`, `italian`, `american`, `mexican`, `british`, `continental`, `middle-eastern`, `greek`. |
| `diet` | Strictly from what `key_ingredients` contains: `vegan` (no dairy, egg, meat, fish, honey), `vegetarian` (dairy allowed, no egg/meat/fish), `eggetarian` (contains egg, no meat/fish), `non_veg` (meat, poultry, fish or seafood). If the dish is normally cooked with ghee, butter, curd, cream, cheese or milk, LIST that ingredient and mark `vegetarian` — never call it vegan. |
| `main_protein` | Used as the variety key (one main protein per day, capped per week). The ingredient that gives the dish most of its protein, from this list ONLY: `paneer`, `tofu`, `soy chunks`, `chickpeas`, `black chickpeas`, `kidney beans`, `black-eyed peas`, `toor dal`, `moong dal`, `masoor dal`, `chana dal`, `urad dal`, `mixed dal`, `whole moong`, `moong sprouts`, `moth beans`, `green peas`, `besan`, `peanuts`, `cashews`, `curd`, `milk`, `cheese`, `eggs`, `chicken`, `mutton`, `fish`, `prawns`, `pork`, `none`. Use `none` when no ingredient is a real protein centre (plain parathas, aloo dishes, rice dishes, most vegetable sabzis, sweets, drinks). |
| `kind` | One of `meal` (complete on its own: biryani, khichdi, dosa with sambar, sandwich, pasta, thali-style combo like Rajma Chawal or Chole Bhature), `curry` (gravy/dal served with roti or rice), `dry` (sabzi/stir-fry served with roti or rice), `rice` (flavoured rice eaten with a side), `bread` (paratha, thepla etc. eaten with curd/pickle/side), `snack`, `soup`, `salad`, `drink`. |
| `serve_with` | Short typical accompaniment when `kind` is `curry`, `dry`, `rice` or `bread` (e.g. "roti or rice", "steamed rice", "curd and pickle", "raita"). `""` otherwise. |
| `minutes` | Realistic home-cooking time, prep plus cooking, EXCLUDING soaking, fermenting or marinating. Integer 5–180. |
| `advance_prep` | `null`, or a short note of steps needed in advance: "soak 8 h", "batter ferments 8–12 h", "marinate 2 h". |
| `key_ingredients` | 3–10 defining ingredients, lowercase, singular-ish everyday names (see naming below). Skip salt, water, oil and generic spices unless they define the dish (e.g. mustard seeds in a tadka, kasuri methi in butter chicken is optional). |

## Ingredient naming

Prefer these names when they apply (they exist in the nutrition data): basmati rice, brown rice, whole wheat flour, whole wheat bread, chickpea flour (use "besan" only as main_protein), chickpeas, kidney beans, moong dal, red lentils (= masoor dal), paneer, yogurt (use "curd" only as main_protein), milk, ghee, butter, heavy cream, cheddar, mozzarella, parmesan, feta, eggs, chicken breast, chicken thigh, salmon, shrimp, canned tuna, tofu, soy chunks, tempeh, peanuts, cashews, almonds, grated coconut, coconut milk, potato, sweet potato, onion, tomatoes, tomato puree, garlic, ginger, green chili, spinach, cauliflower, cabbage, carrot, green peas, green beans, bell pepper, eggplant, mushrooms, sweet corn, zucchini, broccoli, cucumber, lettuce, spring onion, lemon, fresh coriander, fresh mint, cumin seeds, mustard seeds, turmeric, garam masala, chili powder, coriander powder, soy sauce, vinegar, olive oil, sesame oil, pasta, wheat noodles, rice noodles, wheat tortilla, rolled oats, quinoa, couscous, honey, peanut butter, hummus, tahini, mayonnaise.

Other ingredients are fine; use the plain common name: toor dal, urad dal, chana dal, rice, idli rice, flattened rice, semolina, vermicelli, sabudana, ragi flour, jowar flour, bajra flour, maida, curry leaves, tamarind, jaggery, mutton, fish, prawns, okra, bottle gourd, bitter gourd, drumstick, raw banana, yam, pumpkin, methi leaves, kasuri methi, mustard greens, asafoetida, fennel seeds, pav, bread, burger bun, pizza base, pita bread, tortilla chips, schezwan sauce.

## Quality bar

- Only established dishes that home cooks in India actually make or order regularly. No fusion inventions.
- Names: the form most Indians would search for. Put regional spellings in `aliases`.
- No duplicates: one entry per dish; put close variants in `aliases` unless they are genuinely different dishes (Dal Tadka vs Dal Fry is fine; "Dal Tadka" vs "Tadka Dal" is a duplicate).
- Desserts and sweets: leave out, except breakfast sweets eaten as a meal (e.g. Sheera/Rava Kesari is fine only as a breakfast).
- Validate: `python3 -I backend/data/dishes/validate.py backend/data/dishes.jsonl` (also run in CI).
