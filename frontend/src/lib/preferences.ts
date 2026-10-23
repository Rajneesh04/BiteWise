import type { Cuisine, DietPreference, Preferences } from "./types";

export const DEFAULT_PREFERENCES: Preferences = {
  ingredients: [],
  include_pantry_staples: true,
  goal: "balanced",
  targets: { calories: 550, protein_g: 30, carbs_g: null, fat_g: null, priority: "balance" },
  max_cook_minutes: 20,
  cuisine: "surprise",
  cuisines: [],
  diet: "no_preference",
  allergies: [],
  avoid: [],
  servings: 2,
};

/** Quick-select staples. Names match the backend nutrition dataset so macros verify. */
export const STAPLE_GROUPS: { id: string; label: string; items: string[] }[] = [
  { id: "proteins", label: "Proteins", items: ["paneer", "tofu", "eggs", "chicken breast", "chickpeas", "red lentils", "moong dal", "soy chunks", "greek yogurt"] },
  { id: "grains", label: "Grains", items: ["basmati rice", "rolled oats", "quinoa", "whole wheat bread", "wheat tortilla", "pasta", "brown rice"] },
  { id: "produce", label: "Produce", items: ["spinach", "tomatoes", "onion", "bell pepper", "broccoli", "carrot", "cucumber", "mushrooms", "banana", "apple"] },
  { id: "spices", label: "Spices", items: ["cumin seeds", "turmeric", "garam masala", "chili powder", "black pepper", "mustard seeds"] },
];

export const DIETS: { value: DietPreference; label: string }[] = [
  { value: "vegetarian", label: "Vegetarian" },
  { value: "high_protein_veg", label: "High-Protein Veg" },
  { value: "vegan", label: "Vegan" },
  { value: "eggetarian", label: "Eggetarian" },
  { value: "no_preference", label: "Non-Veg" },
];

export const CUISINES: { value: Cuisine; label: string }[] = [
  { value: "indian", label: "Indian Home Style" },
  { value: "mediterranean", label: "Mediterranean" },
  { value: "asian", label: "Pan-Asian" },
  { value: "continental", label: "Continental" },
];

/** "High-Speed" is a time limit rather than a cuisine; it maps to max_cook_minutes. */
export const HIGH_SPEED_MINUTES = 20;
export const RELAXED_MINUTES = 40;

/** Split comma/newline separated text into clean, de-duplicated terms. */
export function parseTerms(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[,\n;]/)) {
    const t = raw.trim().replace(/\s+/g, " ");
    if (t && t.length <= 60 && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out;
}

export function addTerms(list: string[], text: string): string[] {
  const next = [...list];
  for (const t of parseTerms(text)) {
    if (!next.some((o) => o.toLowerCase() === t.toLowerCase())) next.push(t);
  }
  return next;
}

const CUISINE_VALUES = ["indian", "asian", "mediterranean", "continental", "surprise"] as const;

const clamp = (v: unknown, lo: number, hi: number, d: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;

/** Merge stored (possibly stale or tampered) preferences over defaults safely. */
export function hydratePreferences(stored: Partial<Preferences> | null): Preferences {
  if (!stored || typeof stored !== "object") return DEFAULT_PREFERENCES;
  const d = DEFAULT_PREFERENCES;
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 40) : []);
  const oneOf = <T extends string>(v: unknown, opts: readonly T[], def: T): T => (opts.includes(v as T) ? (v as T) : def);
  const t = (stored.targets ?? {}) as Partial<Preferences["targets"]>;
  return {
    ingredients: strings(stored.ingredients),
    include_pantry_staples: typeof stored.include_pantry_staples === "boolean" ? stored.include_pantry_staples : d.include_pantry_staples,
    goal: oneOf(stored.goal, ["high_protein", "weight_management", "balanced", "use_it_up", "custom"] as const, d.goal),
    targets: {
      calories: clamp(t.calories, 100, 3500, d.targets.calories),
      protein_g: clamp(t.protein_g, 3, 250, d.targets.protein_g),
      carbs_g: t.carbs_g == null ? null : clamp(t.carbs_g, 0, 500, 60),
      fat_g: t.fat_g == null ? null : clamp(t.fat_g, 0, 180, 20),
      priority: oneOf(t.priority, ["calories", "protein", "balance"] as const, d.targets.priority),
    },
    max_cook_minutes: ([10, 20, 40] as const).includes(stored.max_cook_minutes as 10) ? (stored.max_cook_minutes as 10 | 20 | 40) : d.max_cook_minutes,
    cuisine: oneOf(stored.cuisine, CUISINE_VALUES, d.cuisine),
    cuisines: (Array.isArray(stored.cuisines) ? stored.cuisines : [])
      .filter((c): c is Preferences["cuisine"] => CUISINE_VALUES.includes(c as Preferences["cuisine"]) && c !== "surprise")
      .filter((c, i, a) => a.indexOf(c) === i),
    diet: oneOf(stored.diet, ["vegetarian", "high_protein_veg", "eggetarian", "vegan", "no_preference"] as const, d.diet),
    allergies: strings(stored.allergies),
    avoid: strings(stored.avoid),
    servings: clamp(stored.servings, 1, 8, d.servings),
  };
}
