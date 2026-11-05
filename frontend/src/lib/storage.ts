import { hydrateStudio, isMenu, isWeekPlan, type SavedSingle, type SavedWeek, type StudioState } from "./studio";
import type { Preferences, Recipe, SavedRecipe } from "./types";

const SAVED_KEY = "bitewise.saved.v1";
const PREFS_KEY = "bitewise.preferences.v1";
const STUDIO_KEY = "bitewise.studio.v1";
const WEEK_KEY = "bitewise.week.v1";
const SINGLE_KEY = "bitewise.single.v1";
const GROCERY_KEY = "bitewise.grocery.v1";

/** Keys from before the MenuGoblin rename, and the keys that replace them. */
export const LEGACY_KEYS: readonly (readonly [string, string])[] = [
  ["menugoblin.saved.v1", SAVED_KEY],
  ["menugoblin.preferences.v1", PREFS_KEY],
];

/**
 * One-time move of pre-rename keys: an old value is copied only when the new key is absent (a
 * newer value always wins), then the old key is removed. A failed copy leaves the old key alone.
 */
export function migrateLegacyKeys(s: Storage): void {
  for (const [oldKey, newKey] of LEGACY_KEYS) {
    try {
      const old = s.getItem(oldKey);
      if (old === null) continue;
      if (s.getItem(newKey) === null) s.setItem(newKey, old);
      s.removeItem(oldKey);
    } catch {
      /* storage full or blocked: try again next load */
    }
  }
}

let migrated = false;

/** localStorage can be missing or throw (private mode, blocked storage). */
function storage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const s = window.localStorage;
    if (!migrated) {
      migrated = true;
      migrateLegacyKeys(s);
    }
    return s;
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

export function saveRecipe(list: SavedRecipe[], recipe: Recipe, now = new Date()): SavedRecipe[] {
  const without = list.filter((s) => s.recipe.id !== recipe.id);
  const next = [{ recipe, savedAt: now.toISOString() }, ...without];
  writeJson(SAVED_KEY, next);
  return next;
}

/** Update a saved copy in place (e.g. after an ingredient swap) without reordering. */
export function updateSaved(list: SavedRecipe[], recipe: Recipe): SavedRecipe[] {
  if (!list.some((s) => s.recipe.id === recipe.id)) return list;
  const next = list.map((s) => (s.recipe.id === recipe.id ? { ...s, recipe } : s));
  writeJson(SAVED_KEY, next);
  return next;
}

export function removeSaved(list: SavedRecipe[], id: string): SavedRecipe[] {
  const next = list.filter((s) => s.recipe.id !== id);
  writeJson(SAVED_KEY, next);
  return next;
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

export const STORAGE_KEYS = { SAVED_KEY, PREFS_KEY, STUDIO_KEY, WEEK_KEY, SINGLE_KEY, GROCERY_KEY };
