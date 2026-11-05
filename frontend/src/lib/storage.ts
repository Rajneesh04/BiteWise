import { hydrateStudio, isMenu, isWeekPlan, type SavedSingle, type SavedWeek, type StudioState } from "./studio";
import type { Preferences, Recipe, SavedRecipe } from "./types";

const SAVED_KEY = "menugoblin.saved.v1";
const PREFS_KEY = "menugoblin.preferences.v1";
const STUDIO_KEY = "menugoblin.studio.v1";
const WEEK_KEY = "menugoblin.week.v1";
const SINGLE_KEY = "menugoblin.single.v1";
const GROCERY_KEY = "menugoblin.grocery.v1";

/** localStorage can be missing or throw (private mode, blocked storage). */
function storage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function readJson<T>(key: string): T | null {
  const s = storage();
  if (!s) return null;
  try {
    const raw = s.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): boolean {
  const s = storage();
  if (!s) return false;
  try {
    s.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function isRecipe(v: unknown): v is Recipe {
  const r = v as Recipe;
  return !!r && typeof r.id === "string" && typeof r.name === "string" && Array.isArray(r.ingredients) && Array.isArray(r.steps);
}

export function loadSaved(): SavedRecipe[] {
  const data = readJson<unknown[]>(SAVED_KEY);
  if (!Array.isArray(data)) return [];
  return data.filter((d): d is SavedRecipe => !!d && isRecipe((d as SavedRecipe).recipe));
}

// Pure list edits (members: the account is the source of truth, nothing is written locally).

export function withSaved(list: SavedRecipe[], recipe: Recipe, now = new Date()): SavedRecipe[] {
  return [{ recipe, savedAt: now.toISOString() }, ...list.filter((s) => s.recipe.id !== recipe.id)];
}

export function withUpdated(list: SavedRecipe[], recipe: Recipe): SavedRecipe[] {
  if (!list.some((s) => s.recipe.id === recipe.id)) return list;
  return list.map((s) => (s.recipe.id === recipe.id ? { ...s, recipe } : s));
}

export function withoutSaved(list: SavedRecipe[], id: string): SavedRecipe[] {
  return list.filter((s) => s.recipe.id !== id);
}

// Browser list (guests): the same edits, written to localStorage.

export function saveRecipe(list: SavedRecipe[], recipe: Recipe, now = new Date()): SavedRecipe[] {
  const next = withSaved(list, recipe, now);
  writeJson(SAVED_KEY, next);
  return next;
}

/** Update a saved copy in place (e.g. after an ingredient swap) without reordering. */
export function updateSaved(list: SavedRecipe[], recipe: Recipe): SavedRecipe[] {
  if (!list.some((s) => s.recipe.id === recipe.id)) return list;
  const next = withUpdated(list, recipe);
  writeJson(SAVED_KEY, next);
  return next;
}

export function removeSaved(list: SavedRecipe[], id: string): SavedRecipe[] {
  const next = withoutSaved(list, id);
  writeJson(SAVED_KEY, next);
  return next;
}

/** Empty the browser list (after its dishes moved into an account). */
export function clearSaved(): void {
  const s = storage();
  try {
    s?.removeItem(SAVED_KEY);
  } catch {
    /* ignore */
  }
}

const IMPORT_LOCK_KEY = "menugoblin.saved-import.v1";
/** How long another tab's import claim blocks this tab from importing the same list. */
export const IMPORT_LOCK_MS = 60_000;

/**
 * Claim the one-time move of the browser's saved dishes into `account`. Returns false when another
 * tab claimed it within IMPORT_LOCK_MS (that tab imports and clears the list). Without storage,
 * the claim always succeeds (the import is an idempotent upsert, so a repeat only re-saves).
 */
export function claimSavedImport(account: string, now = Date.now()): boolean {
  const s = storage();
  if (!s) return true;
  try {
    const raw = s.getItem(IMPORT_LOCK_KEY);
    const held = raw ? (JSON.parse(raw) as { account?: string; at?: number }) : null;
    if (held && held.account === account && typeof held.at === "number" && now - held.at < IMPORT_LOCK_MS && now >= held.at) return false;
    s.setItem(IMPORT_LOCK_KEY, JSON.stringify({ account, at: now }));
    return true;
  } catch {
    return true;
  }
}

/** Release the claim (after the import finished or failed). */
export function releaseSavedImport(): void {
  try {
    storage()?.removeItem(IMPORT_LOCK_KEY);
  } catch {
    /* ignore */
  }
}

export function loadPreferences(): Partial<Preferences> | null {
  return readJson<Partial<Preferences>>(PREFS_KEY);
}

export function storePreferences(p: Preferences): void {
  writeJson(PREFS_KEY, p);
}

export function loadStudio(): StudioState {
  return hydrateStudio(readJson<unknown>(STUDIO_KEY));
}

export function storeStudio(s: StudioState): void {
  writeJson(STUDIO_KEY, s);
}

export function loadWeek(): SavedWeek | null {
  const w = readJson<SavedWeek>(WEEK_KEY);
  if (!w || !isWeekPlan(w.plan) || !w.prefs) return null;
  return { ...w, studio: hydrateStudio(w.studio) };
}

export function storeWeek(w: SavedWeek | null): void {
  const s = storage();
  if (!s) return;
  if (w === null) {
    try {
      s.removeItem(WEEK_KEY);
    } catch {
      /* ignore */
    }
  } else writeJson(WEEK_KEY, w);
}

export function loadSingle(): SavedSingle | null {
  const v = readJson<SavedSingle>(SINGLE_KEY);
  return v && isMenu(v.menu) && v.prefs ? v : null;
}

export function storeSingle(v: SavedSingle): void {
  writeJson(SINGLE_KEY, v);
}

/** Checked grocery items, scoped to one plan id so a new plan starts unchecked. */
export function loadGroceryChecks(planId: string): string[] {
  const v = readJson<{ planId?: string; checked?: unknown }>(GROCERY_KEY);
  if (!v || v.planId !== planId || !Array.isArray(v.checked)) return [];
  return v.checked.filter((x): x is string => typeof x === "string");
}

export function storeGroceryChecks(planId: string, checked: string[]): void {
  writeJson(GROCERY_KEY, { planId, checked });
}

export const STORAGE_KEYS = { SAVED_KEY, PREFS_KEY, STUDIO_KEY, WEEK_KEY, SINGLE_KEY, GROCERY_KEY, IMPORT_LOCK_KEY };
