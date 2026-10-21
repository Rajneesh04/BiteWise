import type { Preferences, Recipe, SavedRecipe } from "./types";

const SAVED_KEY = "menugoblin.saved.v1";
const PREFS_KEY = "menugoblin.preferences.v1";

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

export const STORAGE_KEYS = { SAVED_KEY, PREFS_KEY };
