# MenuGoblin 🧌🍳

> What's cooking, human? Your ingredients. Your goals. A little kitchen magic.

MenuGoblin turns the ingredients you already have into three recipes that fit your nutrition targets, cooking time, cuisine, diet and exclusions. An LLM writes the recipes. Deterministic Rust code calculates the nutrition, checks allergens and diet, and validates targets.

```
frontend/   Next.js 16 + React 19 + TypeScript + Tailwind 4   (browser UI, localStorage)
backend/    Rust: Axum + Tokio + Serde + Rig                 (API, generation, nutrition)
.env.example
```

The browser only talks to the Next.js origin. `/api/*` is proxied to the Rust backend (see `frontend/next.config.ts`), so provider credentials never reach the browser.

---

## Quick start

Prerequisites: Rust 1.95+ (rig-core 0.44 MSRV; built here with 1.97, `rustup update` if older), Node.js 20.9+ (Next.js 16 requirement; built here with 22), npm.

```bash
# 1. Configuration (optional: without a key the backend runs in labelled demo mode)
cp .env.example .env
#    then set OPENAI_API_KEY=sk-... in .env

# 2. Backend  →  http://127.0.0.1:8080
cd backend
cargo run

# 3. Frontend →  http://localhost:3000   (second terminal)
cd frontend
npm install
npm run dev
```

Open http://localhost:3000. The header pill shows **Live · <model>** or **Demo mode**. It shows **Backend offline** if the API isn't reachable.

Production-style frontend: `npm run build && npm run start`.

---

## Configuration

The backend loads `backend/.env`, then `../.env`. Real environment variables take precedence over both files.

| Variable | Default | Purpose |
|---|---|---|
| `MENUGOBLIN_MODE` | `auto` | `auto`: live if the credential exists, else demo. `live`: fail at startup without it. `demo`: always use sample recipes. |
| `MENUGOBLIN_MODEL` | `openai:gpt-5.4-mini` | Provider and model in Rig's `vendor[/format]:model` syntax |
| `OPENAI_API_KEY` | — | Credential for `openai:*` (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, … for other vendors) |
| `OPENAI_BASE_URL` | — | Optional OpenAI-compatible endpoint |
| `MENUGOBLIN_LLM_TIMEOUT_SECS` | `90` | Per-attempt timeout |
| `MENUGOBLIN_LLM_MAX_ATTEMPTS` | `2` | Attempts per request (retries on invalid output and 5xx errors) |
| `MENUGOBLIN_BIND` | `127.0.0.1:8080` | Listen address |
| `MENUGOBLIN_CORS_ORIGIN` | `http://localhost:3000` | Allowed origin for direct browser calls |
| `RUST_LOG` | `menugoblin_backend=info,tower_http=info` | Tracing filter |
| `MENUGOBLIN_BACKEND_URL` | `http://127.0.0.1:8080` | (frontend) proxy target for `/api/*` |

### Switching model or provider

Changing provider is a configuration change only:

```bash
MENUGOBLIN_MODEL=anthropic:claude-sonnet-5-5  ANTHROPIC_API_KEY=...  cargo run
MENUGOBLIN_MODEL=gemini:gemini-3.8-flash      GEMINI_API_KEY=...     cargo run
```

Rig's provider registry (`rig_core::providers::registry::ProviderRef`) builds the model and reads that vendor's credential variable. Two places handle provider differences:

- `backend/src/ai/providers.rs`: a per-vendor profile. It sets whether to use native structured output (OpenAI, Anthropic, Gemini) or a prompted JSON schema (other OpenAI-compatible dialects), and whether `max_tokens` is required.
- `backend/src/ai/schema.rs`: tolerant parsing (code fences, numeric strings, unit spellings) followed by strict validation into Rust types.

The frontend, `recipes/`, `nutrition/` and `validation/` modules never reference a provider.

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
| `backend/src/api/` | Axum routes, typed request/response bodies, error → HTTP mapping. No business logic. |
| `backend/src/ai/` | `RecipeGenerator` trait, Rig backend, provider profiles, prompts, response schemas, demo generator, env-driven construction |
| `backend/src/recipes/` | App schema (`Recipe`, `Menu`, `Preferences`), `MenuService`, serving scaling, dataset-based substitute candidates |
| `backend/src/nutrition/` | Ingredient records, unit conversion, deterministic macro calculation |
| `backend/src/validation/` | Preference limits, allergen and exclusion matching, diet checks, target feasibility and per-recipe target status |
| `backend/data/ingredients.json` | 99 ingredient records (macros per 100 g, density, piece weight, allergens, diet class) |

### API

| Method & path | Body | Returns |
|---|---|---|
| `GET /api/health` | — | mode, provider, model, demo reason, dataset size |
| `POST /api/menu` | `{ preferences, avoid_recipe_names?, variation? }` | `Menu` with 3 recipes and request warnings |
| `POST /api/recipes/{id}/regenerate` | `{ preferences, avoid_recipe_names, variation? }` | one new `Recipe` (the client swaps it into place) |
| `POST /api/recipes/{id}/substitutions` | `{ preferences, recipe, ingredient }` | substitute options with per-serving kcal and protein deltas |
| `POST /api/recipes/{id}/swap` | `{ preferences, recipe, ingredient, replacement }` | updated `Recipe` with nutrition recalculated |

The server is stateless; recipes live in the browser. Recipes sent back by the client are structurally validated, and their nutrition, safety and target fields are always recomputed rather than trusted.

Errors use `{ "error": { "code", "message", "fields"?, "retry_after_secs"? } }`. Status mapping: 400 bad JSON or id mismatch · 404 unknown ingredient · 422 invalid input, unsafe swap, or no acceptable recipe · 429 rate limited · 502 provider, auth or invalid model output · 504 provider timeout. Provider error bodies are logged (truncated) and never returned to clients.

### Generation safeguards

- **Structured output.** OpenAI receives a strict `json_schema` via the Responses API (Rig sanitizes it: `additionalProperties: false`, all fields required). Responses are parsed into `LlmMenu`/`LlmRecipe`, then normalized: 3–5 steps, positive quantities, known units, plausible times and servings.
- **Retries.** Invalid output is retried with the rejection reason fed back to the model. 5xx errors are retried once. A rate limit with `retry-after` ≤ 5 s is waited out once. Auth errors and timeouts are surfaced immediately.
- **Business checks** (`MenuService::finalize`):
  - Drafts with allergens, excluded foods, diet violations or excessive time are rejected and replaced (up to 3 extra attempts).
  - Substitution hints that would reintroduce an exclusion are dropped.
  - Quantities are rescaled if the model ignored the requested serving count.

### Nutrition

- All arithmetic is in grams.
  - Volume units convert via each ingredient's density (tsp 5 ml, tbsp 15 ml, cup 240 ml); `piece` uses typical piece weight.
  - A missing conversion is reported, never guessed.
- Unknown ingredients are never invented.
  - A small unmatched share gives status `partial`, and the note names what was excluded.
  - More than 15 % of weight unmatched, or more than one unmatched item of unknown weight, gives `unverifiable`. Target checks are then skipped.
- `"cooked rice"` deliberately does **not** match the raw-rice record, because per-100 g values differ several-fold.
- If the model gives its own calorie estimate and it differs from the calculation by more than 25 %, a note says so. The calculated value is shown.
- Target status: `on_target`, `near_target`, `off_target`, `infeasible` or `unverifiable`, with explanations such as "Calories are 22% above the 500 kcal target, mostly from ghee."
- Infeasible requests are detected up front (e.g. 70 g protein = 280 kcal > a 250 kcal target; macro targets that don't sum to the calorie target).
- All values are labelled as **estimates** in the UI.

### Allergens and diet

- Allergies and avoided foods are strict exclusions, matched by name/alias and by allergen family through dataset tags. For example, `dairy` excludes paneer, ghee, curd and butter. `nuts` covers peanuts and tree nuts, while `peanuts` alone doesn't exclude almonds. `sesame` catches hummus and tahini. `gluten` catches soy sauce and roti.
- Ingredients missing from the dataset make the allergen status `uncertain`, with a visible warning.
- While allergies are declared, an unverifiable ingredient is never offered or accepted as a swap.
- The UI states that allergen safety can't be guaranteed and that labels should be checked.

### Frontend

- `src/components/MenuGoblinApp.tsx` holds view and state.
  - Regenerating replaces only the selected card.
  - Swapping updates the card, and any saved copy of it.
  - "Generate another menu" passes current dish names so new dishes come back.
  - "Edit preferences" returns to the form with entries intact.
- Preferences and saved recipes persist in `localStorage` (`src/lib/storage.ts`). Stored data is validated on load and tolerates corrupt or blocked storage.
- Loading (rotating goblin messages and skeletons), empty, error (banner and per-card) and success states are implemented. Layout is responsive and checked for horizontal overflow at Pixel 7 size.
- Food photos are hot-linked from images.unsplash.com and chosen by dish keywords. Each card gets a stable, unique photo; a mascot illustration is the fallback.

---

## Tests

```bash
# Backend: 62 tests (unit + integration, no network, no server needed)
cd backend && cargo test
cargo clippy --all-targets          # clean

# Frontend unit tests (Vitest + jsdom): storage, preference hydration, images, API errors, formatting
cd frontend && npm test
npm run lint && npm run typecheck

# End-to-end (Playwright, desktop + mobile). Starts the backend in demo mode and the app if not running.
npx playwright install chromium     # first time only
npm run test:e2e
```

| Suite | Covers |
|---|---|
| `backend/tests/nutrition.rs` | dataset validity and Atwater consistency, lookup (aliases, plurals, descriptors, cooked vs raw), unit conversion and missing-data errors, macro calculation, partial/unverifiable status, serving scaling, rounding |
| `backend/tests/validation.rs` | defaults for missing fields, invalid and non-finite input, allergen families, nut/peanut specificity, hidden allergens, avoid-list precision, uncertain status, diet violations, infeasible targets, target status and explanations |
| `backend/tests/ai.rs` | schema parsing and normalization, provider-friendly schema, provider error mapping (429 with retry-after, 401, 5xx, 504, truncated), retry with feedback, no retry on auth, timeout, config errors |
| `backend/tests/service_api.rs` | 3 distinct verified demo recipes, every demo template verifiable, strict allergen/diet exclusion including substitution hints, regenerate avoids kept recipes, unsafe drafts replaced, time limit, serving normalization, shopping flags, swap recalculation and rejection, substitution filtering and deltas, HTTP round trip, error codes without leaking provider bodies |
| `frontend/e2e/menu.spec.ts` | ingredient add/edit/remove, target display, demo labelling, view recipe, **regenerate keeps the other two cards**, swap and recalc, **saved recipes persist across reload**, another menu, preferences kept, error state, no horizontal overflow (desktop + mobile) |

---

## Known limitations

- **Live model not verified against the real OpenAI API.** No credentials were available when this was built. The Rig integration was verified end to end against a local mock of the OpenAI Responses endpoint: request shape, strict schema, auth header and response parsing. The first live run should be watched in the backend logs.
- **Nutrition data is approximate.** The 99 records are rounded reference values typical of USDA FoodData Central / IFCT-style tables. They were not cross-checked item by item against a specific database release. `NutritionSource` is the seam for plugging in a real database.
- **Small dataset.** LLM recipes that use ingredients outside it get `partial` or `unverifiable` nutrition and uncertain allergen status, by design. The prompt steers the model toward the dataset's names.
- **Demo mode** draws from 20 hand-written templates. It adapts flexible vegetables, portions, protein and servings, but variety is limited, and it may suggest dishes needing one or two extra items (shown as "You'll also need").
- **Allergen matching** is keyword and tag based and deliberately conservative (e.g. a `milk` allergy also excludes coconut milk by name). It is not a substitute for reading labels.
- No auth, accounts or server-side storage. Saved recipes are per browser.
- Unsplash photos are hot-linked. Review Unsplash's license and attribution guidelines before any commercial use.
- MenuGoblin provides meal-planning assistance, not medical or dietetic advice.
