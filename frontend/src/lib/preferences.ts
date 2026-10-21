import type { Preferences } from "./types";

export const DEFAULT_PREFERENCES: Preferences = {
  ingredients: [],
  include_pantry_staples: true,
  goal: "balanced",
  targets: { calories: 550, protein_g: 30, carbs_g: null, fat_g: null, priority: "balance" },
  max_cook_minutes: 20,
  cuisine: "surprise",
  diet: "no_preference",
  allergies: [],
  avoid: [],
  servings: 2,
};

export const EXAMPLE_SETS: { label: string; emoji: string; ingredients: string[] }[] = [
  { label: "Paneer night", emoji: "🧀", ingredients: ["paneer", "spinach", "rice", "tomatoes", "yogurt"] },
  { label: "Pantry rescue", emoji: "🥫", ingredients: ["chickpeas", "red lentils", "onion", "tomatoes", "garlic"] },
  { label: "Tofu stir-fry", emoji: "🥢", ingredients: ["tofu", "broccoli", "carrot", "rice", "soy sauce", "ginger"] },
  { label: "Eggs & greens", emoji: "🍳", ingredients: ["eggs", "spinach", "bell pepper", "bread", "feta"] },
];

export const GOALS: { value: Preferences["goal"]; label: string; hint: string }[] = [
  { value: "high_protein", label: "Build muscle", hint: "High protein" },
  { value: "weight_management", label: "Weight management", hint: "Filling, moderate calories" },
  { value: "balanced", label: "Balanced", hint: "Everyday eating" },
  { value: "use_it_up", label: "Use it up", hint: "Before it expires" },
];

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
    goal: oneOf(stored.goal, ["high_protein", "weight_management", "balanced", "use_it_up"] as const, d.goal),
    targets: {
      calories: clamp(t.calories, 250, 1000, d.targets.calories),
      protein_g: clamp(t.protein_g, 10, 70, d.targets.protein_g),
      carbs_g: t.carbs_g == null ? null : clamp(t.carbs_g, 0, 200, 60),
      fat_g: t.fat_g == null ? null : clamp(t.fat_g, 0, 100, 20),
      priority: oneOf(t.priority, ["calories", "protein", "balance"] as const, d.targets.priority),
    },
    max_cook_minutes: ([10, 20, 40] as const).includes(stored.max_cook_minutes as 10) ? (stored.max_cook_minutes as 10 | 20 | 40) : d.max_cook_minutes,
    cuisine: oneOf(stored.cuisine, ["indian", "asian", "mediterranean", "surprise"] as const, d.cuisine),
    diet: oneOf(stored.diet, ["vegetarian", "vegan", "no_preference"] as const, d.diet),
    allergies: strings(stored.allergies),
    avoid: strings(stored.avoid),
    servings: clamp(stored.servings, 1, 8, d.servings),
  };
}
