# BiteWise 🍽️⚡

> Smart meal planning, calculated nutrition, and precision ingredient swaps.

BiteWise turns the ingredients you already have into three recipes that fit your nutrition targets, cooking time, cuisine, diet, and exclusions. An LLM writes the recipes. Deterministic Rust code calculates the nutrition, checks allergens and diet rules, and validates targets.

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
| `backend/src/api/` | Axum routes (`/health`, `/api/health`, `/api/menu`, `/api/recipes/*`), typed request/response bodies, error mapping |
| `backend/src/ai/` | `RecipeGenerator` trait, Rig backend, provider profiles, prompts, response schemas, demo generator |
| `backend/src/recipes/` | App schema (`Recipe`, `Menu`, `Preferences`), `MenuService`, serving scaling, dataset substitute candidates |
| `backend/src/nutrition/` | Ingredient records, unit conversion, deterministic macro calculation |
| `backend/src/validation/` | Preference limits, allergen and exclusion matching, diet checks, target feasibility |
| `backend/data/ingredients.json` | 99 ingredient records embedded directly into the binary |

---

## Tests

```bash
# Backend: 62 tests (unit + integration, no network, no server needed)
cd backend && cargo test
cargo clippy --all-targets

# Frontend unit tests (Vitest + jsdom): storage, preferences, images, API errors
cd frontend && npm test
npm run lint && npm run typecheck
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

## Disclaimer
BiteWise provides meal-planning assistance and calculated macro estimates, not medical or dietetic advice.
