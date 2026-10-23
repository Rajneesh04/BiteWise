# BiteWise 🍽️⚡

> Smart meal planning, calculated nutrition, and precision ingredient swaps.

BiteWise plans a full week of meals from the ingredients you have. You choose which meals you eat each day (at least two of breakfast, lunch, an evening or pre-workout snack, and dinner) and set daily calories, protein, carbs and fat. BiteWise splits those targets across only the meals you chose and generates Monday to Sunday. Every dish can be swapped on its own, the ingredients roll up into a grocery checklist, and the plan downloads as a two-page A4 PDF. A Single Dish mode suggests three options for one meal.

An LLM writes the recipes. Deterministic Rust code calculates the nutrition, checks allergens and diet rules, and validates targets. There are no accounts, logins or paywalls; plans persist in the browser's localStorage.

```
frontend/   Next.js 16 + React 19 + TypeScript + Tailwind 4   (browser UI, localStorage)
backend/    Rust: Axum + Tokio + Serde + Rig                 (API, generation, nutrition)
.env.example
docker-compose.yml
render.yaml
```

The browser only talks to the Next.js origin. `/api/*` is proxied to the Rust backend (see `frontend/next.config.ts`), so provider credentials never reach the browser.

---

## Quick Start

Prerequisites: Rust 1.95+ (built with 1.99+), Node.js 20.9+ (Next.js 16 requirement; Node 22 recommended), npm.

```bash
# 1. Configuration (optional: without a key the backend runs in labelled demo mode)
cp .env.example .env
#    then set ANTHROPIC_API_KEY=sk-ant-... or OPENAI_API_KEY=sk-... in .env

# 2. Backend  →  http://127.0.0.1:8080
cd backend
cargo run

# 3. Frontend →  http://localhost:3000   (second terminal)
cd frontend
npm install
npm run dev
```

Open http://localhost:3000. The header pill shows **Live · <model>** or **Demo mode**. It shows **Backend offline** if the API isn't reachable.

Production frontend build: `npm run build && npm run start`.

### Docker / Production Run

```bash
docker compose up -d
```

---

## How a week is planned

1. **Cadence.** Each slot has a weight: breakfast 25, lunch 35, snack 15, dinner 30. Shares are the weights normalized over the selected slots only, so Lunch + Snack + Dinner is 43.75% / 18.75% / 37.5%. The same share applies to calories, protein, carbs and fat. The weights live in `backend/src/recipes/model.rs` (`MealSlot::weight`) and are mirrored in `frontend/src/lib/mealPlan.ts`.
2. **Generation.** `POST /api/week` makes one short planning call that returns only dish names for every slot and day, all distinct. Recipes for those names are then written 3 per call (`WEEK_CHUNK`), up to 8 calls at once (`WEEK_PARALLEL`). Every call passes `selected_meal_slots`, `slot_shares`, `daily_targets_per_person` and `this_slot_targets_per_serving`, and states that daily targets are divided proportionally across only those slots (`backend/src/ai/prompts.rs`). If the plan is invalid, generation falls back to one batch per slot. The demo generator always uses the batch path.
3. **Checks.** Every recipe goes through the existing pipeline: allergen/diet rejection, serving normalization, nutrition from the dataset, and target status against its slot target. Only rejected dishes are regenerated, in parallel. If too few distinct recipes fit (for example vegan + 10 minutes), recipes repeat, flagged `repeat: true`, with a warning.
4. **Real dishes.** The model must return established dishes under their standard names (e.g. "Paneer Bhurji", "Dal Tadka") cooked the standard way. Names longer than 6 words, or containing `:` or `!`, are rejected as invented titles and retried with feedback (`check_dish_name` in `backend/src/ai/schema.rs`).
5. **Swap one dish.** `POST /api/week/meals/swap` regenerates one slot of one day. Its target is the daily target minus the other meals' actual macros, clamped to 70–130% of the slot's nominal share, so the day stays near target without one meal absorbing an extreme gap.

Diets: Vegetarian and High-Protein Veg exclude meat, fish and eggs. Eggetarian is vegetarian plus eggs. Vegan excludes all animal products. Non-Veg allows everything. Egg exclusion is enforced as an internal exclusion term, so prompts, checks and demo templates all apply it.

Goal presets (Hypertrophy 2,600 kcal / 180 P / 290 C / 78 F, Fat Loss 1,700 / 150 / 150 / 55, Balanced 2,100 / 110 / 250 / 75) are editable starting points per person per day, not recommendations. The macro inputs show the Atwater arithmetic (4/4/9 kcal per g) and flag gaps against the calorie target; over 20% is reported as conflicting, as the backend's feasibility check also does.

### PDF export

**Download A4 PDF** builds a vector PDF in the browser with `@react-pdf/renderer` (loaded on first use). Page 1 is A4 landscape: daily targets, cadence, the 7-day matrix with key ingredient weights per dish, and daily totals. Page 2 is A4 portrait: the grocery checklist grouped by category, with checkboxes, plus batch-prep tips derived from the list. Fonts are embedded from `frontend/public/fonts` (SIL Open Font License; licenses alongside).

The `/api/*` rewrite is proxied by Next.js with a 30 s default timeout; `next.config.ts` raises `experimental.proxyTimeout` to 5 minutes because a live week is several model calls.

---

## Configuration

The backend loads `backend/.env`, then `../.env`. Real environment variables take precedence over both files.

| Variable | Default | Purpose |
|---|---|---|
| `BITEWISE_MODE` | `auto` | `auto`: live if credential exists, else demo. `live`: fail at startup without it. `demo`: deterministic sample recipes. |
| `BITEWISE_MODEL` | `anthropic:claude-haiku-5-5` | Provider and model in Rig's `vendor[/format]:model` syntax |
| `ANTHROPIC_API_KEY` | — | Credential for `anthropic:*` |
| `OPENAI_API_KEY` | — | Credential for `openai:*` (`GEMINI_API_KEY`, … for other vendors) |
| `OPENAI_BASE_URL` | — | Optional OpenAI-compatible endpoint |
| `BITEWISE_LLM_TIMEOUT_SECS` | `90` | Per-attempt timeout |
| `BITEWISE_LLM_MAX_ATTEMPTS` | `2` | Attempts per request (retries on invalid output and 5xx errors) |
| `BITEWISE_BIND` | `0.0.0.0:8080` (or `PORT`) | Listen address |
| `BITEWISE_CORS_ORIGIN` | `*` | Allowed origin for direct browser calls |
| `RUST_LOG` | `bitewise_backend=info,tower_http=info` | Tracing filter |
| `BITEWISE_BACKEND_URL` | `http://127.0.0.1:8080` | (frontend) proxy target for `/api/*` |

*(Note: Legacy `MENUGOBLIN_*` variable names remain supported as fallbacks).*

---

## Architecture

```
HTTP (api/)  ──►  MenuService (recipes/service.rs)
                     │  depends only on traits
                     ├─► RecipeGenerator (ai/mod.rs)
                     │      ├─ LlmRecipeGenerator<RigBackend>   live: Rig DynModel<Completion>
                     │      └─ DemoGenerator                    deterministic templates
                     ├─► NutritionSource (nutrition/dataset.rs) ─ StaticNutritionDb (data/ingredients.json)
                     └─► validation/ (input limits, allergens & diet, target feasibility)
```

| Module | Responsibility |
|---|---|
| `backend/src/api/` | Axum routes (`/health`, `/api/health`, `/api/menu`, `/api/week`, `/api/week/meals/swap`, `/api/recipes/*`), typed request/response bodies, error mapping |
| `backend/src/ai/` | `RecipeGenerator` trait, Rig backend, provider profiles, prompts, response schemas, demo generator |
| `backend/src/recipes/` | App schema (`Recipe`, `Menu`, `Preferences`, `MealSlot`, `WeekPlan`), `MenuService` (menus, weeks, slot swaps), cadence math (`plan.rs`), serving scaling, dataset substitute candidates |
| `backend/src/nutrition/` | Ingredient records, unit conversion, deterministic macro calculation |
| `backend/src/validation/` | Preference limits, allergen and exclusion matching, diet checks, target feasibility |
| `backend/data/ingredients.json` | 99 ingredient records embedded directly into the binary |

### API

| Method & path | Body | Returns |
|---|---|---|
| `GET /api/health` | — | mode, provider, model, demo reason, dataset size |
| `POST /api/week` | `{ preferences, daily_targets, meal_slots, days?, variation?, avoid_recipe_names? }` | `WeekPlan`: `days[]` of `meals[]` (`slot`, `share`, `targets`, `recipe`, `repeat`), `slot_shares`, `warnings` |
| `POST /api/week/meals/swap` | `{ preferences, daily_targets, meal_slots, slot, other_meals, avoid_recipe_names, variation? }` | one `PlannedMeal` |
| `POST /api/menu` | `{ preferences, meal_slot?, avoid_recipe_names?, variation?, count? }` | `Menu` (single-dish mode) |
| `POST /api/recipes/{id}/regenerate` | `{ preferences, meal_slot?, avoid_recipe_names, variation? }` | one `Recipe` |
| `POST /api/recipes/{id}/substitutions` | `{ preferences, recipe, ingredient }` | substitute options with per-serving deltas |
| `POST /api/recipes/{id}/swap` | `{ preferences, recipe, ingredient, replacement }` | updated `Recipe`, nutrition recalculated |

`meal_slots` accepts `breakfast`, `lunch`, `snack`, `dinner` (capitalized names are accepted too). Daily limits: 1,000–5,000 kcal, 30–350 g protein, 0–700 g carbs, 0–250 g fat. Per-meal limits: 100–3,500 kcal, 3–250 g protein, 0–500 g carbs, 0–180 g fat.

---

## Tests

```bash
# Backend: 76 tests (unit + integration, no network, no server needed)
cd backend && cargo test
cargo clippy --all-targets

# Frontend unit tests (Vitest + jsdom): cadence math, macro checks, grocery aggregation,
# storage and persistence, preferences, images, API errors
cd frontend && npm test
npx next typegen && npm run lint && npm run typecheck

# End-to-end (Playwright, desktop + mobile; starts the backend in demo mode if needed)
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/path/to/chromium npm run test:e2e
```

---

## Deployment

### 1. Render Blueprint
Connect your repository on [Render](https://render.com) and deploy using [`render.yaml`](render.yaml). It automatically sets up:
- `bitewise-backend`: Web service running the Rust Docker container with health check on `/health`.
- `bitewise-frontend`: Web service running Next.js standalone container connected to the backend.

### 2. Vercel + Railway
- Deploy `frontend/` to **Vercel** with `BITEWISE_BACKEND_URL` pointing to your backend URL.
- Deploy `backend/` to **Railway** using its Dockerfile.

---

## Known limitations

- **Live 7-day generation has not been run against a real provider from this change.** The prompt and request flow are covered by a recording mock backend (`backend/tests/week.rs`). Expect a live week to take roughly as long as the slowest slot's batch call, plus any retries.
- **The dish-name check is a heuristic.** It catches invented titles by length and punctuation; a short invented name would pass.
- **Demo mode** has 36 templates (20 main meals, 8 breakfasts, 8 snacks), named by their standard dish names. Strict diets with short time limits run out of distinct dishes, and those slots repeat.
- **Diet is single-choice.** Cuisine styles are multi-select; "High-Speed" sets a 20-minute limit per meal rather than acting as a cuisine.
- **Nutrition data is approximate** (99 reference records). See the per-recipe status and notes.

## Disclaimer
BiteWise provides meal-planning assistance and calculated macro estimates, not medical or dietetic advice.
