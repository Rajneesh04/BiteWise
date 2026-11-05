# MenuGoblin freemium: design and API contract

Status: implemented (v1, 2026-11-04). Payments are **not** part of v1: signing in with Google is the wall. The model is built so paid top-ups can be added later without changing the quota mechanics. Usage events double as product metrics.

## 1. Tiers and quotas (hardcoded config)

Single source of truth: `backend/src/entitlements.rs` (`TierConfig` for `guest` and `member`, plus `admin` = member with no quotas). The frontend never hardcodes limits; it reads them from `GET /api/me`.

| | Guest (no sign-in) | Member (Google sign-in, free) | Admin (`BITEWISE_ADMIN_EMAILS`) |
|---|---|---|---|
| `week` (new 7-day plan) | **1 lifetime** | **4 per rolling 30 days** | unlimited |
| `meal_swap` (swap one meal in a week, with or without a wish) | 3 lifetime | 40 per rolling 30 days | unlimited |
| `dish` (single-dish menu of 3 + each "New dish" regenerate) | 3 per day | 20 per day | unlimited |
| `substitution` (AI ingredient alternatives) | 3 per day | 20 per day | unlimited |
| features.macros (per-meal macros, day totals, drawer/card nutrition, target checks) | **false** | true | true |
| features.pdf / features.export / features.import | false | true | true |
| features.custom_targets (anything except a goal preset's exact numbers) | true | true | true |
| features.special_requests | true | true | true |
| features.cuisines (cuisine selection) | true | true | true |
| features.ingredient_swaps (`/substitutions` and `/swap`) | true | true | true |
| features.max_slots | 4 | 4 | 4 |

Customisation is open to guests at launch (decision 2026-11-04). The flags stay in the config and are still enforced when set to false, so any of them can be tightened later by editing `entitlements.rs`. Guests can set their own macro targets but cannot see how the plan scores against them until they sign in.

Always allowed for everyone (safety/essentials): diet, allergies, avoid list, pantry, cook time, servings, goal presets.

Anti-farming: guest `week` is also limited per hashed client IP: `BITEWISE_GUEST_WEEKS_PER_IP` (default 3 per rolling 30 days; `0` disables; e2e sets 0). IP hash = SHA-256(`BITEWISE_IP_SALT` or internal key, ip), never the raw IP.

"Day" windows reset at 00:00 Asia/Kolkata. "30d" windows are rolling; `resets_at` = when the oldest counted use leaves the window. Lifetime windows have `resets_at: null`.

Quota mechanics: **reserve before work, release on failure.** A reservation inserts a `usage` row (state `pending`) inside a transaction serialised per subject (Postgres `pg_advisory_xact_lock(hashtext(subject))`); counting includes pending rows; on success the row becomes `done`; on error/cancel/timeout it is deleted. Future paid top-ups = extra allowance rows (`grants`), not schema changes.

## 2. Identity

- **Guest:** the Next proxy sets cookie `mg_guest` (UUIDv4, HttpOnly, SameSite=Lax, Secure when `APP_ORIGIN` is https, Path=/, Max-Age 400 days) on any `/api/*` call that lacks it, and forwards `x-bitewise-guest: <uuid>`.
- **Member:** Google Identity Services button (popup, ID token) → `POST /api/auth/google {credential}` (Next route handler) verifies with `jose` (RS256 via Google JWKS, `aud`=`GOOGLE_CLIENT_ID`, `iss` ∈ {`accounts.google.com`,`https://accounts.google.com`}, exp, `nonce` = `mg_nonce` cookie from `GET /api/auth/nonce`), requires `email_verified`, then calls backend `POST /api/auth/session` server-to-server and sets `mg_session` (HS256 JWT, `SESSION_SECRET`, claims `{sub,email,name,picture}`, 30 days, HttpOnly, SameSite=Lax, Secure when https). `POST /api/auth/logout` clears it.
- **Dev/e2e login:** `POST /api/auth/dev {email,name}` exists only when `BITEWISE_DEV_LOGIN=1` (404 otherwise); sets the same session with `sub = "dev:" + email`. Never set in production (render.yaml does not set it; startup logs a warning when it is on).
- **Forwarding:** the proxy sends `x-bitewise-user: base64url(JSON {sub,email,name,picture})` only from a verified session. The backend trusts `x-bitewise-user`, `x-bitewise-guest` and `x-bitewise-client-ip` only when the request carries the valid `x-bitewise-key`, or when no internal key is configured (local dev).
- **Caller resolution (backend):** user header → member/admin; else guest header → guest; else (no identity) → guest keyed by hashed IP (`ip:<hash>`), so direct API hits are still limited.
- **CSRF:** the proxy rejects state-changing requests (POST) whose `Origin` is present and ≠ `APP_ORIGIN` (when `APP_ORIGIN` is set) with 403 `bad_origin`; POST bodies must be `application/json`.

## 3. Storage

`Store` trait (`backend/src/store/`), two implementations: `PgStore` (sqlx 0.9, runtime `sqlx::query`, embedded migrations via `sqlx::migrate!`) when `DATABASE_URL` is set, else `MemoryStore` (dev, tests, e2e). `BITEWISE_REQUIRE_DATABASE=1` makes startup fail without a database (set in render.yaml).

Tables: `users(id uuid pk, google_sub text unique, email, name, picture, created_at, last_seen_at)`, `guests(id uuid pk, created_at, last_seen_at, user_id uuid null)`, `plans(id text pk, owner_user uuid null, owner_guest uuid null, body jsonb /* {plan, preferences, request} */, created_at, updated_at)`, `usage(id bigserial, subject text, kind text, state text, plan_id text null, created_at)`, `events(id bigserial, ts timestamptz, name text, user_id uuid null, guest_id uuid null, props jsonb)`, `feedback(id bigserial, ts, user_id null, guest_id null, rating smallint null, category text, message text, contact text null, page text null, plan_id text null)`.

Production: Render Postgres `basic-256mb`, region singapore, `diskSizeGB: 1`; services also in singapore (internal URL needs same region).

## 4. Response views (server-side stripping)

Public responses never include `source` (provider/model/prompt). For callers without `features.macros`, every recipe has `nutrition: null` and `target_check: null`, every `SubstituteOption` has `per_serving_after/calories_change_per_serving/protein_change_per_serving: null`, and the containing object carries `"locked": ["macros"]` (`WeekPlan.locked`, `Menu.locked`; empty array when nothing is locked). Plans are stored unstripped, so signing in reveals the macros of a guest's existing week.

## 5. Endpoints

All browser calls go through the Next proxy allowlist (`frontend/src/lib/server/proxy.ts`). Classes: week / ai / cheap.

### New
- `GET /api/me` [cheap] → `Me`:
  ```json
  {"user": {"email":"a@b.c","name":"A","picture":"https://…"} | null,
   "tier": "guest" | "member" | "admin",
   "features": {"macros":false,"pdf":false,"export":false,"import":false,"custom_targets":true,"special_requests":true,"cuisines":true,"ingredient_swaps":true,"max_slots":4},
   "quotas": [{"kind":"week","limit":1,"used":0,"remaining":1,"window":"lifetime","resets_at":null},
              {"kind":"meal_swap",…},{"kind":"dish",…},{"kind":"substitution","limit":3,"window":"day",…}]}
  ```
  `limit: null` = unlimited (admin). Window ∈ `lifetime|day|30d`.
- `POST /api/auth/session` (backend only; called by the Next sign-in route with the key, user header and guest header; **not** in the browser allowlist) → upserts the user, links the guest (`guests.user_id`), moves guest-owned plans to the user, records `sign_up` (first time) or `sign_in`; returns `Me`.
- `GET /api/plans/latest` [cheap] → `{plan: WeekPlan(view), preferences, request} | 404 not_found`. Most recent week of the caller.
- `GET /api/plans/{id}` [cheap] → same shape; 404 unless owned by the caller.
- `POST /api/events` [cheap] `{name, props?, path?}` → 204. Allowed client names: `page_view`, `sign_in_click`, `sign_in_prompt_view`, `pdf_download`, `export_plan`, `import_plan`, `paywall_view`, `pay_interest` (props `{answer:"yes"|"no", offer}`), `feedback_open`, `grocery_open`, `tab_view`. Unknown name → 400. Props ≤ 1 KB, string/number/bool values only. Rate: 120/hour/subject.
- `POST /api/feedback` [cheap] `{rating?: 1-5, category: "bug"|"idea"|"dish"|"other", message: 1..2000 chars, contact?: ≤200 chars, page?: ≤200, plan_id?}` → 201 `{ok:true}`. Rate: 5/hour/subject. Stored as plain text.
- `GET /api/admin/summary?days=30` [cheap] (admins only; others get 404) → see §6.
- `GET /api/admin/feedback?limit=50&before=<id>` [cheap] (admins only) → `{items:[{id,ts,rating,category,message,contact,page,plan_id,who:"member"|"guest",email?}], next_before: id|null}`.

### Changed
- `GET /api/health` → `{"status":"ok","demo":bool}` only.
- `POST /api/week/stream` (and `/api/week`, which is removed from the browser allowlist): quota `week`; guests: feature checks (§1) → 403 `sign_in_required`; result stored in `plans` (owner = caller) and returned as a view.
- `POST /api/week/meals/swap`: body adds **`plan_id`** (required) and **`day`** (0-6). The server loads the stored plan (owned by caller), takes preferences, targets, slots, other meals and other recipes from it (client copies of those fields are ignored and may be omitted), applies the swap, persists the plan and returns the `PlannedMeal` (view). Quota `meal_swap`; the `request` field needs `special_requests`.
- `POST /api/menu`, `POST /api/recipes/{id}/regenerate`: quota `dish` (one unit per call); view stripping; feature checks.
- `POST /api/recipes/{id}/substitutions`: needs `ingredient_swaps`; quota `substitution`.
- `POST /api/recipes/{id}/swap`: needs `ingredient_swaps`; no quota (no LLM).

### Errors (added)
- 403 `sign_in_required` — guest hit a locked feature or used up a guest quota. `error.feature` (e.g. `"special_requests"`) or `error.quota` (`{kind,limit,used,window,resets_at}`).
- 429 `quota_exceeded` — member used up a quota; `error.quota` as above; message names the reset date.
- 404 `not_found` — unknown/foreign plan.
- 403 `bad_origin` (proxy).

Server-recorded events: `guest_first_seen`, `sign_up`, `sign_in`, `week_generated {tier, slots, ms}`, `week_failed {code}`, `meal_swap {tier, with_request}`, `dish_generated {tier}`, `substitution {tier}`, `quota_hit {kind, tier}`, `feature_locked {feature, tier}`, `feedback {category}`.

## 6. Metrics (admin dashboard `/admin`)

`GET /api/admin/summary?days=N` (1-90, default 30), buckets by Asia/Kolkata date:
```json
{"generated_at":"…","days":30,
 "totals":{"visitors":0,"guests":0,"members":0,"weeks":0,"meal_swaps":0,"dishes":0,"feedback":0},
 "daily":[{"date":"2026-11-04","visitors":0,"new_guests":0,"sign_ups":0,"active_members":0,
           "weeks_guest":0,"weeks_member":0,"meal_swaps":0,"dishes":0,"quota_hits":0,"paywall_views":0,"feedback":0}],
 "funnel":{"visited":0,"first_week":0,"hit_guest_limit":0,"signed_up":0,"second_week":0},
 "retention":{"signups":0,"returned_d1":0,"returned_d7":0},
 "pay_interest":{"yes":0,"no":0},
 "quota_hits_by_kind":{"week":0,"meal_swap":0,"dish":0,"substitution":0},
 "events_by_name":{"page_view":0}}
```
Visitors = distinct guest/user ids with any event that day. Funnel counts distinct subjects in the window: visited (page_view) → first_week → hit_guest_limit (quota_hit/feature_locked as guest) → signed_up → second_week (members with ≥1 week after sign-up). Retention: of members who signed up in the window, how many had any event 1+ and 7+ days after sign-up.

## 7. Frontend surfaces

- Header: "Sign in with Google" (GIS button) or avatar menu (name, email, usage meters, Sign out).
- Usage hints: under "Plan my week": "1 free week · no sign-in needed" / "3 of 4 weeks left this month".
- Locks: macros areas show a lock chip "Sign in to see macros"; locked controls (custom macros, cuisines, special requests, 4th slot, PDF, export, import, ingredient swap) open the sign-in prompt instead of acting.
- Sign-in prompt (`sign_in_required` or a locked control): what signing in unlocks, with the guest's current week kept.
- Quota-exceeded prompt (members): reset date + pay-interest question ("Would you pay ₹99 for 3 more weeks?" Yes / Not now → `pay_interest`). Offer text in `frontend/src/lib/offer.ts`.
- Feedback button (always visible) → dialog (rating, category, message, optional contact; prefilled email when signed in).
- `/admin`: totals, daily table and bar charts, funnel, retention, pay interest, recent feedback; `noindex`.
- New/updated pages: `/pricing` (Guest vs Free account, "paid packs coming"), `/contact`, `/privacy` and `/terms` rewritten for accounts and server storage, footers link all legal pages.

## 9. My plans and saved dishes (v1.1, 2026-11-05)

Signed-in members keep their weeks and saved dishes in their account, on every device. Guests keep saved dishes in the browser only (as before) and can open only their own guest week.

### Endpoints (all through the proxy allowlist; class cheap)
- `GET /api/plans?limit=20&before=<cursor>` → `{"items":[PlanSummary], "next_before": string|null}`, newest first (by `updated_at`, ties by id), caller-owned only (member: owner_user; guest: owner_guest). `limit` 1–50, default 20. `before` is an opaque cursor returned as `next_before`.
  - `PlanSummary` = `{"id", "created_at", "updated_at", "meal_slots": ["breakfast",…], "days": 7, "preview": ["Masala Dosa","Rajma Chawal","Paneer Tikka"], "request": string|null}`; `preview` = first up to 3 distinct dish names from day 0 in slot order. Timestamps are RFC 3339 UTC.
- `GET /api/plans/latest`, `GET /api/plans/{id}`: unchanged shape plus `created_at`, `updated_at` (RFC 3339) at the top level.
- `POST /api/plans/{id}/delete` → 204; 404 unless owned. Deleting also deletes the plan's usage link (`usage.plan_id` set to null, the quota use still counts).
- `GET /api/saved` → `{"items":[{"recipe": Recipe(view), "saved_at": RFC3339}]}`, newest first, max 200. Members only; guests get 403 `sign_in_required` with `error.feature = "saved_sync"`.
- `POST /api/saved` `{"recipe": Recipe}` → 201 `{"recipe": Recipe(view), "saved_at"}`. Upsert by `recipe.id` (saving again refreshes `saved_at` and the stored recipe). The server validates the recipe structurally (same checks as `/substitutions`), drops `source`, recomputes nutrition from the ingredients with the dataset (so client numbers are never trusted), and caps body at 64 KB. More than 200 saved → 422 `invalid_input` field `recipe` "You can save up to 200 dishes. Remove some first.". Members only.
- `POST /api/saved/import` `{"recipes": [Recipe, …]}` (≤ 200) → 200 `{"imported": n, "items": [...]}`: bulk upsert used once after sign-in to move the browser's saved dishes into the account; invalid entries are skipped (counted in `"skipped": n`). Members only.
- `POST /api/saved/{recipe_id}/delete` → 204 (204 also when it wasn't saved). Members only.

### Storage
Migration `0002_saved_recipes.sql` (never edit 0001: it is already applied in production): `saved_recipes(user_id uuid not null references users(id) on delete cascade, recipe_id text not null, recipe jsonb not null, saved_at timestamptz not null default now(), primary key (user_id, recipe_id))`, index `(user_id, saved_at desc)`; index `plans(owner_user, updated_at desc)` and `plans(owner_guest, updated_at desc)` if not present. MemoryStore mirrors it. Retention: saved recipes live as long as the account.

### Events
Client event names added to the allowlist: `plans_open`, `plan_reopen`, `plan_delete`, `saved_open`. Server events: `recipe_saved`, `recipe_unsaved`, `saved_import {n}`.

### Frontend
- Account menu → **My plans** (members): a slide-over listing PlanSummary rows (date "Mon 3 Nov", meal slots, the 3 preview dish names, the wish if any), "Load more" via `next_before`, **Open** loads the week (`GET /api/plans/{id}`) into the week view and localStorage, **Delete** with confirm-in-place (no browser dialogs). The current week is marked "Open now". Guests see a sign-in prompt when they tap My plans (reason `my_plans`).
- Saved dishes: for members the account is the source of truth (`GET /api/saved` on sign-in/app load; save/unsave call the API with optimistic UI and rollback on error); for guests localStorage as today. Right after sign-in, if the browser has saved dishes, call `/api/saved/import` once, then clear the local list and show a toast "Moved N saved dishes to your account". Saved drawer header says "Saved to your account" (member) or "Saved in this browser · Sign in to keep them on every device" (guest).

## 8. Not in v1 (next steps)
Payments (Razorpay Orders + Checkout + webhook, credits as `grants`), refund/shipping policy pages (needed for Razorpay activation), account deletion self-service (v1: by email request via contact page), GST invoices.
