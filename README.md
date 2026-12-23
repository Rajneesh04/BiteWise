# MenuGoblin 🍽️⚡

**Plan a week of meals from what's already in your kitchen, sized to your calories and macros.**

**Try it: [menugoblin.food](https://menugoblin.food)** (one free week, no sign-up)

[![40-second demo: set a diet and pantry, plan the week, swap an ingredient and a dish, then the grocery list and PDF](docs/demo/menugoblin-demo.webp)](docs/demo/menugoblin-demo.mp4)

<sub>[Watch the 40-second demo in full quality](docs/demo/menugoblin-demo.mp4). Recorded on a local build, signed in, with sample dishes; planning a live week takes longer.</sub>

![A planned week: breakfast, lunch and dinner for Monday to Sunday, with calories and macros per dish](docs/screenshots/week.png)

<p>
  <img src="docs/screenshots/grocery.png" alt="Grocery checklist grouped by aisle" width="66%">
  <img src="docs/screenshots/mobile.png" alt="The week on a phone, one day at a time" width="31%">
</p>

> Smart meal planning, calculated nutrition, and precision ingredient swaps.

MenuGoblin plans a full week of meals from the ingredients you have. You choose which meals you eat each day (at least two of breakfast, lunch, an evening or pre-workout snack, and dinner) and set daily calories, protein, carbs and fat. MenuGoblin splits those targets across only the meals you chose and generates Monday to Sunday. Every dish can be swapped on its own, the ingredients roll up into a grocery checklist, and the plan downloads as a two-page A4 PDF. A Single Dish mode suggests three options for one meal.

An LLM writes the recipes. Deterministic Rust code calculates the nutrition, checks allergens and diet rules, and validates targets. Visitors get one free week without an account; signing in with Google unlocks macros, PDF and plan files, and a larger monthly allowance (see [Accounts, limits and metrics](#accounts-limits-and-metrics)). Plans are stored in Postgres and cached in the browser.

> The repository, crate, Docker images, `BITEWISE_*` environment variables and internal `x-bitewise-*` headers keep the old internal name (BiteWise) so existing deployment settings keep working. Cookies are `mg_*`, localStorage keys `menugoblin.*`, and plan files use format id `menugoblin.week`.

```
frontend/   Next.js 16 + React 19 + TypeScript + Tailwind 4   (browser UI, Google sign-in, API proxy)
backend/    Rust: Axum + Tokio + Serde + Rig + sqlx          (API, generation, nutrition, accounts, quotas)
docs/freemium.md                                             (tiers, quotas, API contract, metrics)
.env.example
docker-compose.yml
render.yaml
```

The browser only talks to the Next.js origin. `/api/*` is handled by a route handler (`frontend/src/app/api/[...path]/route.ts`) that forwards an allowlist of routes to the Rust backend, adding a shared secret, the visitor's IP, an anonymous visitor id (`mg_guest` cookie) and, for signed-in visitors, the verified Google account (`mg_session` cookie). Provider credentials and the backend address never reach the browser.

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

Open http://localhost:3000. A notice appears if the backend is in demo mode (no model key) or unreachable. Without `DATABASE_URL` the backend keeps accounts and plans in memory; for Postgres locally, use `docker compose` or set `DATABASE_URL`.

Production frontend build: `npm run build && npm run start`.

### Docker / Production Run

```bash
export BITEWISE_INTERNAL_KEY=$(openssl rand -hex 32)   # shared by both containers
docker compose up -d --build
```

Only the frontend port (3000) is published; the backend is reachable only from the frontend container.

---

## How a week is planned

1. **Cadence.** Each slot has a weight: breakfast 25, lunch 35, snack 15, dinner 30. Shares are the weights normalized over the selected slots only, so Lunch + Snack + Dinner is 43.75% / 18.75% / 37.5%. The same share applies to calories, protein, carbs and fat. The weights live in `backend/src/recipes/model.rs` (`MealSlot::weight`) and are mirrored in `frontend/src/lib/mealPlan.ts`.
2. **Dish choice from the catalog.** With a live model, dishes come from the curated catalog (`backend/data/dishes.jsonl`, see below). For each slot the server shortlists catalog dishes that fit the diet, allergies, avoid list, time limit and cuisines, ranked by pantry overlap (plus protein-forward dishes for high-protein goals) with a seeded shuffle so weeks vary. One planner call picks from the shortlist (`DISH_OPTIONS`, up to 30 per slot); names that aren't options are replaced. Variety rules are then enforced deterministically from the catalog's main proteins, with no extra model calls. If planning fails, the best-ranked options are used directly. Recipes are written 3 per call (`WEEK_CHUNK`), up to 8 calls at once (`WEEK_PARALLEL`), and each call gets the dish's key ingredients and usual accompaniment so one serving is the full plate. If a slot has fewer than 3 catalog dishes for the preferences, that week falls back to free generation (the model names dishes itself). The demo generator never uses the catalog.
3. **Checks.** Every recipe goes through the existing pipeline: allergen/diet rejection, serving normalization, nutrition from the dataset, and target status against its slot target. Only rejected dishes are regenerated, in parallel. If too few distinct recipes fit (for example vegan + 10 minutes), recipes repeat, flagged `repeat: true`, with a warning.
4. **Real dishes.** The model must return established dishes under their standard names (e.g. "Paneer Bhurji", "Dal Tadka") cooked the standard way. Names longer than 6 words, or containing `:` or `!`, are rejected as invented titles and retried with feedback (`check_dish_name` in `backend/src/ai/schema.rs`).
5. **Variety.** A main protein (paneer, chana, chicken, …) appears at most once per day and at most `ceil(meals / 6)` times a week (minimum 2). The planner is told the rules; if its plan breaks them, it is asked again with the specific violations, up to 3 times (`PLAN_ATTEMPTS`). After the recipes are written, each dish's main protein is recomputed from its ingredient weights (the ingredient with the most protein per serving, at least 6 g, from the protein, legume, dairy, nut or seed groups), and violating dishes are rewritten with those proteins excluded, up to 2 rounds (`VARIETY_ROUNDS`). Code: `backend/src/recipes/variety.rs`.
6. **Swap one dish.** `POST /api/week/meals/swap` regenerates one slot of one day. Its target is the daily target minus the other meals' actual macros, clamped to 70–130% of the slot's nominal share. The day's other recipes are sent along, and their main proteins are excluded from the replacement.
7. **Progress and cancellation.** The stream sends `progress` events (`planning`, `writing` with done/total, `checking`, `fixing`), a `ping` every 10 s, then one `result` or `error` event. Closing the connection stops generation and cancels in-flight model calls. The whole week has a server deadline (`BITEWISE_WEEK_DEADLINE_SECS`).

Diets: Vegetarian and High-Protein Veg exclude meat, fish and eggs. Eggetarian is vegetarian plus eggs. Vegan excludes all animal products. Non-Veg allows everything. Egg exclusion is enforced as an internal exclusion term, so prompts, checks and demo templates all apply it.

Goal presets (Hypertrophy 2,600 kcal / 180 P / 290 C / 78 F, Fat Loss 1,700 / 150 / 150 / 55, Balanced 2,100 / 110 / 250 / 75) are editable starting points per person per day, not recommendations. The macro inputs show the Atwater arithmetic (4/4/9 kcal per g) and flag gaps against the calorie target; over 20% is reported as conflicting, as the backend's feasibility check also does.

### PDF export

**Download A4 PDF** builds a vector PDF in the browser with `@react-pdf/renderer` (loaded on first use). Page 1 is A4 landscape: daily targets, cadence, the 7-day matrix with key ingredient weights per dish, and daily totals. Page 2 is A4 portrait: the grocery checklist grouped by category, with checkboxes, plus batch-prep tips derived from the list. Fonts are embedded from `frontend/public/fonts` (SIL Open Font License; licenses alongside).

### Input studio

The left panel is a numbered accordion: Meal cadence (or Which meal?), Pantry, Goal, Daily macros, Diet & style, Special requests, Exclusions. One step is open at a time; closed steps show the current choice in one line, so the whole setup stays visible. **Next** opens the following step, visited steps show a check, Pantry is flagged until it has an ingredient, and a field error from the backend opens the step that holds it.

### Special requests

The input studio has a free-text **Special requests** box ("Rajma chawal on Sunday, more South Indian breakfasts, no deep-fried snacks"), and the meal drawer has **Swap for something specific** ("Masala Dosa", "something with paneer"). Both are sent as `request` (≤ 300 characters) with `/api/week`, `/api/week/stream`, `/api/week/meals/swap`, `/api/menu` and `/api/recipes/{id}/regenerate`.

- Catalog dishes named in the request are offered first for their slot (and may exceed the time limit, since they were asked for by name). Wanted words ("paneer", "south indian", "pasta") boost matching dishes and let them past the cuisine filter; "no X" / "without X" excludes them.
- A dish the catalog doesn't have, named in the request, is written by the model (in a week, the planner may place it; in a swap, free generation writes it).
- Diet, allergies, the avoid list and every server-side check still apply: the request is guidance, not an override.

**Prompt-injection guardrails.** The request is passed to the model as a JSON data field (`special_request`) with an explicit rule that it is the person's wish, can't override the hard rules, and that instructions inside it are ignored. Before that, requests that address the model rather than describe food are refused with a 422 on `request`: phrases such as "ignore previous instructions", "system prompt", "you are now", "act as", role markers (`system:`, `<|`), code fences, braces, and links (`validation::input::injection_signal`; the refusal is logged without the text). After generation, recipes containing links, markup or code are rejected, and all output still goes through the schema, dish-name, diet, allergen and time checks. Free text is also rate limited like every model route.

### Dish catalog

`backend/data/dishes.jsonl` holds 596 dishes, one JSON object per line: name, aliases, meal slots, cuisine, region, diet (vegan, vegetarian, eggetarian, non_veg), main protein, kind (meal, curry, dry, rice, bread, snack, soup, salad, drink), usual accompaniment, minutes, advance prep (soaking, fermenting, marinating) and key ingredients. Coverage: 456 Indian dishes across regions (breakfasts, North and South mains, East, Northeast, West and Central, snacks and street food), 85 continental (sandwiches, pasta, pizza, wraps, Mexican, salads, soups, Western breakfasts), 48 Asian (Indo-Chinese, momos, Thai, Burmese) and 7 Mediterranean. By slot: 119 breakfast, 396 lunch, 181 snack, 438 dinner. By diet: 244 vegan, 171 vegetarian, 27 eggetarian, 154 non-veg.

Swaps, "another dish" and single-dish ideas pick from the catalog too. Authoring rules and allowed values: `backend/data/dishes/SPEC.md`. After editing, run `python3 -I backend/data/dishes/validate.py backend/data/dishes.jsonl` (checks fields, duplicate names/aliases, and that the diet matches the listed ingredients) and `cargo test --test catalog --test catalog_week`. About 91% of key-ingredient mentions have nutrition records. The rest are mostly spice blends, leaves and garnishes used in small amounts (curry leaves, asafoetida, chaat masala, kasuri methi, ajwain, amchur, sev).

### Pantry

Ingredients stay required. **Add an everyday Indian pantry** fills the list in one tap with ~30 common items (onion, tomatoes, atta, rava, poha, toor/moong/masoor dal, rajma, chana, spices…), skipping dairy for vegans, eggs for vegetarians, anything on the allergy or avoid lists, and duplicates, up to the 40-item limit. The quick-add tabs (proteins, grains, produce, spices) use Indian kitchen names.

### Plan files

**Export** saves the current week (plan, inputs, settings) as `menugoblin-week-YYYY-MM-DD.json`; **Import** loads one. Both need sign-in. Signed-in users' weeks are also saved to their account and load on any device, so files are mainly for keeping or sharing a week. Files are validated before use (`frontend/src/lib/planFile.ts`); an imported week that isn't in the account can be viewed but not swapped.

---

## Accounts, limits and metrics

Full design: [`docs/freemium.md`](docs/freemium.md). Limits live in one file, `backend/src/entitlements.rs`; the frontend reads them from `GET /api/me`, so changing a number needs no frontend change.

| | Visitor (no sign-in) | Free account (Google) |
|---|---|---|
| New weeks | 1 | 4 per rolling 30 days |
| Meal swaps | 3 | 40 per rolling 30 days |
| Single-dish ideas | 3 per day | 20 per day |
| AI ingredient alternatives | 3 per day | 20 per day |
| Macros, daily totals, target checks | hidden (removed server-side) | shown |
| PDF, plan export/import | no | yes |
| Customisation (targets, cuisines, special requests, 4 meals) | yes | yes |

Admins (`BITEWISE_ADMIN_EMAILS`) have no limits. "Day" resets at midnight IST. A use is reserved before generation and returned if it fails, times out or is cancelled. Visitors are also limited to `BITEWISE_GUEST_WEEKS_PER_IP` free weeks per IP per 30 days (IPs are stored only as salted hashes). Signing in keeps the visitor's week and reveals its macros. Each customisation flag can be switched off per tier in `entitlements.rs`; the UI then shows that control locked.

When a signed-in user runs out, the dialog shows the reset date and asks whether they would pay for more (offers in `frontend/src/lib/offer.ts`); answers are recorded as `pay_interest` events. Payments are not built yet.

**Metrics.** First-party only: product events (`page_view`, `week_generated`, `quota_hit`, `sign_up`, …) go to the `events` table. `/admin` (admins only; 404 for everyone else) shows daily visitors, new visitors, sign-ups, active users, weeks by tier, swaps, dishes, limit hits, the funnel (visited → first week → hit the visitor limit → signed up → second week), day-1/day-7 return, pay-interest answers and feedback.

**My plans and saved dishes.** Signed-in users' weeks (every generation and swap) and saved dishes are stored in their account and load on any device: the account menu's **My plans** lists past weeks (open, delete) and the Saved drawer reads from the account. Guests keep saved dishes in the browser; on sign-in they are moved into the account once. Saved recipes' nutrition is recalculated on the server. Details: `docs/freemium.md` §9.

**Feedback.** The Feedback button on every page opens a form (rating, category, message, optional contact) stored in the `feedback` table and listed on `/admin`.

**Sign-in.** Google Identity Services issues an ID token; `POST /api/auth/google` verifies it (RS256 against Google's keys, audience, issuer, expiry, a one-time nonce cookie, verified email) and sets an HttpOnly `mg_session` cookie (HS256 JWT, 30 days). The proxy forwards the verified account to the backend, which trusts identity headers only with the internal key. Setup: Google Cloud Console → Credentials → OAuth client ID → *Web application*; add your origin (and `http://localhost:3000` for local testing) to *Authorized JavaScript origins*; set `GOOGLE_CLIENT_ID` and `SESSION_SECRET` on the frontend. The default scopes (openid, email, profile) need no Google verification; showing your logo and name on the consent screen needs brand verification (a few business days).

**Local testing without Google:** set `BITEWISE_DEV_LOGIN=1` on both services and `POST /api/auth/dev {"email","name"}`. The Playwright suite does this. Never set it in production; the backend refuses to start with it when `BITEWISE_REQUIRE_DATABASE` is set.

---

## Iterating on the prompt

Prompts are versioned files in `backend/prompts/<version>/` (`system.md`, `planner.md`) and compiled into the binary. `v3` (default) adds the variety rules; `v2` is the previous prompt, kept as a baseline. Select with `BITEWISE_PROMPT_VERSION`; to edit without recompiling, point `BITEWISE_PROMPTS_DIR` at a directory containing `<version>/system.md` and `<version>/planner.md`.

The eval runner generates weeks for 12 scenarios (`backend/eval/scenarios.json`: paneer-heavy vegetarian, vegan, dairy allergy, strict pantry, 20-minute meals, …) and scores them:

```bash
cd backend
cargo run --release --bin eval -- list                                  # previous runs
cargo run --release --bin eval -- run --judge                            # live model + LLM judge
cargo run --release --bin eval -- run --prompt v2 --no-variety-check     # baseline: old prompt, no server checks
cargo run --release --bin eval -- run --only paneer-heavy-veg --repeat 3
cargo run --release --bin eval -- compare eval/runs/<a> eval/runs/<b>    # side by side, shared scenarios only
cargo run --release --bin eval -- run --no-catalog                       # free generation, to compare against the catalog
cargo run --release --bin eval -- run --demo                             # no API calls (smoke test)
```

Each run writes `eval/runs/<timestamp>-<prompt>/` with `results.jsonl` (one record per week: stats, metrics, every dish), `plans/*.json` and `scorecard.md`. Metrics: protein repeats per day and per week, variety violations, distinct proteins, daily kcal and protein error, meals on target, pantry use, items to buy, unverified ingredients, non-standard dish names, latency, model calls and exact provider-reported tokens. `--judge` adds a second model's 1–5 scores for real dishes, coherence, variety and practicality, with listed issues. The scorecard also lists ingredients without nutrition data, which is the to-do list for `backend/data/ingredients.json`.

Workflow: copy `prompts/v3` to `prompts/v4`, edit, run `eval run --prompt v4 --judge` and `compare` against the last v3 run, then switch the default in `backend/src/ai/prompt_set.rs` once v4 wins.

---

## Configuration

The backend loads `backend/.env`, then `../.env`. Real environment variables take precedence over both files. The frontend reads its variables at request time unless marked *build*.

**Backend**

| Variable | Default | Purpose |
|---|---|---|
| `BITEWISE_MODE` | `auto` | `auto`: live if credential exists, else demo. `live`: fail at startup without it (use in production). `demo`: deterministic sample recipes. |
| `BITEWISE_MODEL` | `anthropic:claude-haiku-5-5` | Provider and model in Rig's `vendor[/format]:model` syntax |
| `ANTHROPIC_API_KEY` | — | Credential for `anthropic:*` (`OPENAI_API_KEY`, `GEMINI_API_KEY`, … for other vendors) |
| `OPENAI_BASE_URL` | — | Optional OpenAI-compatible endpoint |
| `BITEWISE_PROMPT_VERSION` | `v3` | Prompt files to use |
| `BITEWISE_PROMPTS_DIR` | — | Load prompts from disk instead of the compiled-in copies |
| `BITEWISE_LLM_TIMEOUT_SECS` | `90` | Per-call timeout |
| `BITEWISE_LLM_MAX_ATTEMPTS` | `2` | Attempts per call (retries on invalid output and transient errors) |
| `BITEWISE_MAX_INFLIGHT_LLM` | `16` | Concurrent provider calls across all users (0 = no cap); extra calls queue |
| `BITEWISE_INTERNAL_KEY` | — | Shared secret (16+ characters). When set, `/api/*` and `/metrics` require it in `x-bitewise-key`, and the proxy's `x-bitewise-client-ip` is trusted for rate limits. **Required in production.** |
| `BITEWISE_RATE_WEEK_PER_HOUR` | `10` | Weeks per visitor per hour (0 = unlimited) |
| `BITEWISE_RATE_AI_PER_HOUR` | `60` | Swaps, dish ideas and substitutions per visitor per hour |
| `BITEWISE_RATE_CHEAP_PER_HOUR` | `300` | Other API calls per visitor per hour |
| `BITEWISE_DAILY_TOKEN_BUDGET` | `0` | Provider tokens per UTC day before model routes return `503 daily_limit` (0 = unlimited) |
| `BITEWISE_WEEK_DEADLINE_SECS` | `150` | Whole-week deadline (`504 week_timeout`) |
| `BITEWISE_BODY_LIMIT_KB` | `512` | Maximum request body |
| `BITEWISE_BIND` | `0.0.0.0:$PORT`, else `127.0.0.1:8080` | Listen address |
| `BITEWISE_CORS_ORIGIN` | unset (no CORS) | Only needed if browsers call the backend directly: `*` or a comma-separated origin list |
| `BITEWISE_LOG_FORMAT` | `text` | `json` for one JSON object per log line |
| `RUST_LOG` | `bitewise_backend=info,tower_http=info` | Tracing filter |
| `DATABASE_URL` | unset (in-memory) | Postgres for accounts, plans, usage, events, feedback. Migrations run at startup. |
| `BITEWISE_REQUIRE_DATABASE` | unset | `1`: refuse to start without `DATABASE_URL` or `BITEWISE_INTERNAL_KEY` (production) |
| `BITEWISE_ADMIN_EMAILS` | — | Comma-separated Google emails with `/admin` access and no limits |
| `BITEWISE_IP_SALT` | internal key | Salt for hashed client IPs |
| `BITEWISE_GUEST_WEEKS_PER_IP` | `3` | Free weeks per visitor IP per 30 days (0 = off) |
| `BITEWISE_DEV_LOGIN` | unset | `1`: accept dev sign-ins (local testing only) |

Rate limits, the token budget and metrics are kept in memory per backend instance and reset on restart. Calls whose provider response has no token counts are not counted against the budget.

**Frontend**

| Variable | Default | Purpose |
|---|---|---|
| `BITEWISE_BACKEND_URL` | `http://127.0.0.1:8080` | Backend URL, or `host:port` |
| `BITEWISE_INTERNAL_KEY` | — | Same value as the backend's |
| `BITEWISE_CLIENT_IP_HEADER` | — | Header holding the visitor IP, if a CDN sets one (e.g. `cf-connecting-ip`). Otherwise the right-most `X-Forwarded-For` entry is used. |
| `BITEWISE_TRUSTED_PROXY_HOPS` | `1` | Proxies in front of Next.js that append to `X-Forwarded-For` |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | — | Optional Cloudflare Turnstile check before each week generation. Both or neither. |
| `BITEWISE_CONTACT_EMAIL` | — | Shown on the privacy and terms pages |
| `BITEWISE_SITE_URL` | — | *build*: public URL for canonical links, `sitemap.xml` and social cards (Docker build argument) |
| `GOOGLE_CLIENT_ID` | — | Google OAuth client id. Without it (or `SESSION_SECRET`) sign-in is hidden. |
| `SESSION_SECRET` | — | Signs `mg_session`; 32+ characters (`openssl rand -base64 32`) |
| `APP_ORIGIN` | `BITEWISE_SITE_URL` | Public origin; POSTs from other origins get `403 bad_origin`; `https` enables Secure cookies |
| `BITEWISE_DEV_LOGIN` | unset | `1`: enables `POST /api/auth/dev` (local testing only) |

Without a proxy in front of Next.js (e.g. plain `docker compose`), there is no `X-Forwarded-For`, so all visitors share one rate-limit bucket and the per-IP free-week limit is skipped. On Render, check the first request's log: the proxy warns if it cannot determine the visitor IP; then set `BITEWISE_CLIENT_IP_HEADER` or `BITEWISE_TRUSTED_PROXY_HOPS`.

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
| `backend/src/api/` | Axum routes, typed request/response bodies, error mapping, week streaming; `guard.rs`: internal key, rate limits, token budget, metrics; `identity.rs`: visitor/account from trusted headers; `quota.rs`: reservations; `view.rs`: per-tier response stripping; `account.rs`: me, sign-in session, plans, events, feedback, admin |
| `backend/src/entitlements.rs` | Tier features and quotas (the hardcoded config), goal presets, IST windows |
| `backend/src/store/`, `backend/migrations/` | `Store` trait with Postgres (sqlx) and in-memory implementations; schema |
| `backend/src/ai/` | `RecipeGenerator` trait, Rig backend, provider profiles, prompts and prompt versions, response schemas, usage meter, demo generator |
| `backend/src/recipes/` | App schema (`Recipe`, `Menu`, `Preferences`, `MealSlot`, `WeekPlan`), `MenuService` (menus, weeks, slot swaps), dish catalog and shortlists (`catalog.rs`), cadence math (`plan.rs`), variety rules (`variety.rs`), serving scaling, dataset substitute candidates |
| `backend/src/eval/`, `src/bin/eval.rs` | Prompt evaluation: scenarios, metrics, judge, scorecards |
| `backend/src/nutrition/` | Ingredient records, unit conversion, deterministic macro calculation |
| `backend/src/validation/` | Preference limits, allergen and exclusion matching, diet checks, target feasibility |
| `backend/data/ingredients.json` | 203 ingredient records embedded in the binary. 104 carry a `source` with the USDA FoodData Central SR Legacy fdc_id they copy (and any approximation); the original 99 are approximate reference values |

### API

| Method & path | Body | Returns |
|---|---|---|
| `GET /api/health` | — | `{ status, demo }` |
| `GET /api/me` | — | account (or null), tier, features, quotas |
| `GET /api/plans/latest`, `GET /api/plans/{id}` | — | the caller's stored week (stripped per tier), with `created_at`/`updated_at` |
| `GET /api/plans?limit=&before=` | — | the caller's weeks, newest first: `{ items: [{ id, created_at, updated_at, meal_slots, days, preview, request }], next_before }` |
| `POST /api/plans/{id}/delete` | — | 204 |
| `GET /api/saved`, `POST /api/saved`, `POST /api/saved/import`, `POST /api/saved/{recipe_id}/delete` | `{ recipe }` / `{ recipes }` | saved dishes (members only, ≤ 200) |
| `POST /api/events` | `{ name, props?, path? }` | 204; allowlisted names only |
| `POST /api/feedback` | `{ rating?, category, message, contact?, page?, plan_id? }` | 201 |
| `GET /api/admin/summary?days=`, `GET /api/admin/feedback` | — | admin metrics / feedback (404 for non-admins) |
| `POST /api/week/stream` | same as `/api/week` | NDJSON: `progress` / `ping` events, then `result` (`plan`) or `error` (`status`, `error`) |
| `POST /api/week` | `{ preferences, daily_targets, meal_slots, days?, variation?, avoid_recipe_names?, request? }` | `WeekPlan`: `days[]` of `meals[]` (`slot`, `share`, `targets`, `recipe`, `repeat`), `slot_shares`, `warnings` |
| `POST /api/week/meals/swap` | `{ plan_id, day, slot, variation?, request? }` (the stored plan supplies everything else) | one `PlannedMeal`; the stored plan is updated |
| `POST /api/menu` | `{ preferences, meal_slot?, avoid_recipe_names?, variation?, count?, request? }` | `Menu` (single-dish mode) |
| `POST /api/recipes/{id}/regenerate` | `{ preferences, meal_slot?, avoid_recipe_names, variation?, request? }` | one `Recipe` |
| `POST /api/recipes/{id}/substitutions` | `{ preferences, recipe, ingredient }` | substitute options with per-serving deltas |
| `POST /api/recipes/{id}/swap` | `{ preferences, recipe, ingredient, replacement }` | updated `Recipe`, nutrition recalculated |

Errors are `{ "error": { "code", "message", "fields"?, "retry_after_secs"?, "feature"?, "quota"? } }`. Plan codes: `sign_in_required` (403, a visitor limit or locked feature), `quota_exceeded` (429, with `quota.resets_at`), `not_found` (404), `unavailable` (503, storage). Launch-related codes: `unauthorized` (401), `too_many_requests` (429, with `Retry-After`), `daily_limit` (503), `week_timeout` (504), `payload_too_large` (413); from the frontend proxy: `not_found` (route not allowlisted), `challenge_failed` (403, Turnstile), `backend_unavailable` (503), `proxy_timeout` (504).

`meal_slots` accepts `breakfast`, `lunch`, `snack`, `dinner` (capitalized names are accepted too). Daily limits: 1,000–5,000 kcal, 30–350 g protein, 0–700 g carbs, 0–250 g fat. Per-meal limits: 100–3,500 kcal, 3–250 g protein, 0–500 g carbs, 0–180 g fat.

---

## Tests

```bash
# Backend: 179 tests (unit + integration, no network, no server needed; in-memory store)
cd backend && cargo test
# Store and freemium suites against Postgres too (37 tests; each test creates its own database)
BITEWISE_TEST_DATABASE_URL=postgres://postgres@localhost:5432/postgres cargo test --test store --test freemium --test library
cargo clippy --all-targets -- -D warnings

# Frontend unit tests (Vitest + jsdom): cadence math, macro checks, grocery aggregation,
# storage, week stream reader, plan files, proxy allowlist and client IP, sessions, events, library (75 tests)
cd frontend && npm test
npx next typegen && npm run lint && npm run typecheck

# End-to-end (Playwright, desktop + mobile, 49 tests each: planner, accounts and limits, My plans and saved dishes, content pages,
# admin, feedback, axe accessibility scans; starts the backend in demo mode with dev sign-in if needed).
# PW_PORT / PW_BACKEND_PORT / NEXT_DIST_DIR allow parallel runs.
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/path/to/chromium npm run test:e2e
```

CI (`.github/workflows/ci.yml`) runs all of the above plus an eval smoke test, `npm audit`, `cargo audit` and both Docker builds.

---

## Deploying

### Free hosting (Vercel + Render + Neon)

The live site runs on three free tiers; the only running cost is model usage.

| Part | Host | Notes |
|---|---|---|
| Frontend (`frontend/`) | Vercel Hobby | Import the repo with root directory `frontend`. The `/api` proxy route sets `maxDuration = 300`, enough for a week plus a backend cold start. |
| Backend (`backend/`) | Render free web service, Docker | [`render.yaml`](render.yaml). Free services sleep after 15 minutes idle and take about a minute to wake; the app shows "Waking up" and retries until the backend answers. |
| Database | Neon free | Use the **direct** (non-pooled) connection string with `sslmode=require`. Migrations run on backend start. |

Put the backend in the same region as the database: each request makes several database round trips.

**Backend environment (Render):** `DATABASE_URL`, `BITEWISE_REQUIRE_DATABASE=1`, `BITEWISE_INTERNAL_KEY` (generated), `ANTHROPIC_API_KEY`, `BITEWISE_MODE=live`, `BITEWISE_DAILY_TOKEN_BUDGET` (default in the blueprint: 3,000,000 tokens a day, about 25-30 weeks), `BITEWISE_ADMIN_EMAILS`, `BITEWISE_IP_SALT`.

**Frontend environment (Vercel):** `BITEWISE_BACKEND_URL` (the Render service's `https://` URL), `BITEWISE_INTERNAL_KEY` (the same value as the backend's), `APP_ORIGIN` and `BITEWISE_SITE_URL` (the public origin, e.g. `https://menugoblin.food`), `GOOGLE_CLIENT_ID`, `SESSION_SECRET` (32+ characters), `BITEWISE_CONTACT_EMAIL`, optional Turnstile keys. If the domain is proxied by Cloudflare, also set `BITEWISE_CLIENT_IP_HEADER=cf-connecting-ip`, or every visitor shares Cloudflare's IP for the per-IP limits.

The backend's URL is public, but `/api/*` refuses any request without the internal key, and the backend will not start with `BITEWISE_REQUIRE_DATABASE=1` and no key. Also set a monthly spend limit on the model provider's API key: the daily token budget is in memory and starts over when the backend restarts.

Docker Compose (above) still runs all three parts on one machine.

### Operations

- **Health:** `GET /health` on the backend (open), `GET /` on the frontend.
- **Product metrics:** `/admin` on the site (admin emails only).
- **Retention:** expired visitor data and old events, usage and feedback are purged daily, matching the periods on `/privacy`. Account deletion requests (via `/contact`) are manual: delete the user's rows.
- **Metrics:** `GET /metrics` on the backend (Prometheus text, requires `x-bitewise-key`): requests by route class, unauthorized, rate-limited and budget-rejected requests, weeks by outcome (ok, failed, timeout, cancelled), week seconds, variety cells left, rejected dishes, model calls, invalid responses, tokens total and today.
- **Logs:** `BITEWISE_LOG_FORMAT=json`. Every request has an `x-request-id` (set by the frontend proxy, returned to the browser, included in backend log spans). IP addresses are not logged.
- **Cost control:** `BITEWISE_DAILY_TOKEN_BUDGET`, the per-visitor rate limits and `BITEWISE_MAX_INFLIGHT_LLM`. Also set a spend limit in the model provider's console.

---

## Known limitations

- **Live generation has only been exercised against mock providers in tests.** Run `cargo run --release --bin eval -- run --judge` with a real key before launch and review `scorecard.md`.
- **Payments are not built.** Signing in is the only upgrade; `pay_interest` events measure demand. Razorpay (Orders + Checkout + webhook) is the planned route and needs refund/cancellation and delivery policy pages before activation.
- **One backend instance.** Concurrent swaps on the same plan are serialised in-process.
- **Plans imported from a file** that aren't in the account can be viewed but not swapped.
- **Hourly limits are per instance.** Rate limits, the token budget and Prometheus metrics live in memory (quotas and product metrics are in Postgres). With more than one backend instance, or after a restart, they start over.
- **Turnstile is untested against Cloudflare from this environment.** The verification code follows Cloudflare's documented Siteverify API; test with your keys before enabling it.
- **Legal pages are drafts** written from the app's actual behaviour. Have them reviewed; they name Indian law but were not written by a lawyer.
- **The dish-name check is a heuristic.** It catches invented titles by length and punctuation; a short invented name would pass.
- **Main protein detection** uses the bundled nutrition data; ingredients without a record don't count towards variety.
- **Demo mode** has 36 templates (20 main meals, 8 breakfasts, 8 snacks). Strict diets with short time limits run out of distinct dishes, and those slots repeat.
- **Nutrition data is approximate.** 104 of 203 records copy USDA FoodData Central SR Legacy values (some are stated approximations, e.g. finger millet uses USDA millet flour, poha uses raw white rice, rohu/catla use carp); the original 99 are rounded reference values not checked against a specific release. IFCT 2017 would be a better source for Indian staples once its licence is confirmed. See the per-recipe status and notes.

## Disclaimer
MenuGoblin provides meal-planning assistance and calculated macro estimates, not medical or dietetic advice. See `/disclaimer`, `/privacy` and `/terms` in the app.

## License

MIT. See [LICENSE](LICENSE).
