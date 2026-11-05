import type { Cuisine, DietPreference, Preferences } from "./types";

/** Quick-select staples. Names match the backend nutrition dataset so macros verify. */
export const STAPLE_GROUPS: { id: string; label: string; items: string[] }[] = [
  { id: "proteins", label: "Proteins", items: ["paneer", "toor dal", "moong dal", "masoor dal", "chana dal", "rajma", "kabuli chana", "soy chunks", "tofu", "curd", "eggs", "chicken breast", "fish"] },
  { id: "grains", label: "Grains", items: ["basmati rice", "atta", "rava", "poha", "rolled oats", "besan", "whole wheat bread", "pasta", "ragi flour"] },
  { id: "produce", label: "Produce", items: ["onion", "tomatoes", "potato", "spinach", "cauliflower", "green peas", "okra", "carrot", "bottle gourd", "capsicum", "mushrooms", "banana"] },
  { id: "spices", label: "Spices", items: ["cumin seeds", "mustard seeds", "turmeric", "chili powder", "coriander powder", "garam masala", "curry leaves", "asafoetida"] },
];

/** A typical Indian home kitchen, added in one tap. Diet-specific items are filtered by {@link generalPantry}. */
export const GENERAL_PANTRY: { item: string; needs?: "dairy" | "egg" }[] = [
  { item: "onion" },
  { item: "tomatoes" },
  { item: "potato" },
  { item: "ginger" },
  { item: "garlic" },
  { item: "green chili" },
  { item: "coriander leaves" },
  { item: "lemon" },
  { item: "spinach" },
  { item: "cauliflower" },
  { item: "green peas" },
  { item: "carrot" },
  { item: "basmati rice" },
  { item: "atta" },
  { item: "rava" },
  { item: "poha" },
  { item: "toor dal" },
  { item: "moong dal" },
  { item: "masoor dal" },
  { item: "rajma" },
  { item: "kabuli chana" },
  { item: "besan" },
  { item: "peanuts" },
  { item: "cumin seeds" },
  { item: "mustard seeds" },
  { item: "turmeric" },
  { item: "chili powder" },
  { item: "coriander powder" },
  { item: "garam masala" },
  { item: "curd", needs: "dairy" },
  { item: "milk", needs: "dairy" },
  { item: "paneer", needs: "dairy" },
  { item: "ghee", needs: "dairy" },
  { item: "eggs", needs: "egg" },
];

/** Most ingredients the backend accepts in one request. */
export const MAX_INGREDIENTS = 40;

/**
 * `current` plus the everyday pantry, skipping what the diet or exclusions rule out and what's
 * already listed, capped at {@link MAX_INGREDIENTS}.
 */
export function generalPantry(current: string[], diet: DietPreference, exclusions: string[] = []): string[] {
  const noDairy = diet === "vegan";
  const noEgg = diet === "vegan" || diet === "vegetarian" || diet === "high_protein_veg";
  const excluded = exclusions.map((e) => e.toLowerCase().trim()).filter(Boolean);
  const out = [...current];
  for (const { item, needs } of GENERAL_PANTRY) {
    if (out.length >= MAX_INGREDIENTS) break;
    if ((needs === "dairy" && noDairy) || (needs === "egg" && noEgg)) continue;
    if (excluded.some((e) => item.includes(e) || e.includes(item) || (e === "dairy" && needs === "dairy"))) continue;
    if (out.some((v) => v.toLowerCase() === item)) continue;
    out.push(item);
  }
  return out;
}

/** The everyday pantry on its own for a diet: what a fresh visitor starts with. */
export function defaultPantry(diet: DietPreference, exclusions: string[] = []): string[] {
  return generalPantry([], diet, exclusions);
}

/** Whether `list` is exactly the everyday pantry for this diet (in any order), i.e. not edited by hand. */
export function isDefaultPantry(list: string[], diet: DietPreference, exclusions: string[] = []): boolean {
  const d = defaultPantry(diet, exclusions);
  const have = new Set(list.map((v) => v.toLowerCase().trim()));
  return list.length === d.length && have.size === d.length && d.every((i) => have.has(i));
}

export const exclusionsOf = (p: Pick<Preferences, "allergies" | "avoid">): string[] => [...p.allergies, ...p.avoid];

/** Change the diet; an untouched everyday pantry follows it (e.g. drops eggs for vegetarians). */
export function withDiet(p: Preferences, diet: DietPreference): Preferences {
  const ex = exclusionsOf(p);
  return { ...p, diet, ingredients: isDefaultPantry(p.ingredients, p.diet, ex) ? defaultPantry(diet, ex) : p.ingredients };
}

/** Change allergies or foods to leave out; an untouched everyday pantry drops what they exclude. */
export function withExclusions(p: Preferences, change: Partial<Pick<Preferences, "allergies" | "avoid">>): Preferences {
  const next = { ...p, ...change };
  return isDefaultPantry(p.ingredients, p.diet, exclusionsOf(p)) ? { ...next, ingredients: defaultPantry(p.diet, exclusionsOf(next)) } : next;
}

export const DEFAULT_PREFERENCES: Preferences = {
  // A fresh visitor starts with the everyday pantry, so the first week needs no typing.
  ingredients: defaultPantry("no_preference"),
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

export const DIETS: { value: DietPreference; label: string }[] = [
  { value: "vegetarian", label: "Vegetarian" },
  { value: "high_protein_veg", label: "High-Protein Veg" },
  { value: "vegan", label: "Vegan" },
  { value: "eggetarian", label: "Eggetarian" },
  { value: "no_preference", label: "Non-Veg" },
];

/** The big diet buttons in quick setup. High-protein veg is a variant of Veg, picked under More options. */
export const QUICK_DIETS: { value: DietPreference; label: string }[] = [
  { value: "vegetarian", label: "Veg" },
  { value: "eggetarian", label: "Veg + egg" },
  { value: "no_preference", label: "Non-veg" },
  { value: "vegan", label: "Vegan" },
];

/** The quick-setup button a diet shows as. */
export const quickDiet = (d: DietPreference): DietPreference => (d === "high_protein_veg" ? "vegetarian" : d);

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
  const diet = oneOf(stored.diet, ["vegetarian", "high_protein_veg", "eggetarian", "vegan", "no_preference"] as const, d.diet);
  const allergies = strings(stored.allergies);
  const avoid = strings(stored.avoid);
  const ingredients = strings(stored.ingredients);
  return {
    // Nothing stored yet: start from the everyday pantry for this diet.
    ingredients: ingredients.length ? ingredients : defaultPantry(diet, [...allergies, ...avoid]),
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
    diet,
    allergies,
    avoid,
    servings: clamp(stored.servings, 1, 8, d.servings),
  };
}
