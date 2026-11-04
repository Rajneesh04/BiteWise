// Meal cadence, macro math and day totals. Slot weights mirror
// backend/src/recipes/model.rs (MealSlot::weight) so the UI preview matches
// what the server generates against.

import type { DailyTargets, DayPlan, HealthGoal, Macros, MealSlot, NutritionTargets, TargetPriority } from "./types";

export const MIN_SLOTS = 2;

export const SLOTS: { value: MealSlot; label: string; short: string; weight: number }[] = [
  { value: "breakfast", label: "Breakfast", short: "Bkfst", weight: 25 },
  { value: "lunch", label: "Lunch", short: "Lunch", weight: 35 },
  { value: "snack", label: "Evening / Pre-Workout Snack", short: "Snack", weight: 15 },
  { value: "dinner", label: "Dinner", short: "Dinner", weight: 30 },
];

export const SLOT_LABEL: Record<MealSlot, string> = {
  breakfast: "Breakfast",
  lunch: "Lunch",
  snack: "Snack",
  dinner: "Dinner",
};

const ORDER: MealSlot[] = ["breakfast", "lunch", "snack", "dinner"];

export function normalizeSlots(slots: readonly MealSlot[]): MealSlot[] {
  return ORDER.filter((s) => slots.includes(s));
}

/** Fraction of the day for each selected slot (sums to 1). */
export function slotShares(slots: readonly MealSlot[]): { slot: MealSlot; share: number }[] {
  const sel = normalizeSlots(slots);
  const total = sel.reduce((a, s) => a + SLOTS.find((x) => x.value === s)!.weight, 0);
  if (total <= 0) return [];
  return sel.map((slot) => ({ slot, share: SLOTS.find((x) => x.value === slot)!.weight / total }));
}

/** Whole-number percentages that always add up to 100 (largest remainder). */
export function sharePercents(slots: readonly MealSlot[]): Record<string, number> {
  const shares = slotShares(slots);
  const raw = shares.map((s) => s.share * 100);
  const floors = raw.map(Math.floor);
  let left = 100 - floors.reduce((a, b) => a + b, 0);
  const order = raw.map((v, i) => [v - floors[i], i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (left <= 0) break;
    floors[i] += 1;
    left -= 1;
  }
  return Object.fromEntries(shares.map((s, i) => [s.slot, floors[i]]));
}

const r1 = (v: number) => Math.round(v * 10) / 10;

export function slotTargets(daily: DailyTargets, share: number, priority: TargetPriority = "balance"): NutritionTargets {
  return {
    calories: Math.round(daily.calories * share),
    protein_g: r1(daily.protein_g * share),
    carbs_g: r1(daily.carbs_g * share),
    fat_g: r1(daily.fat_g * share),
    priority,
  };
}

/** Targets for one dish in single-dish mode: its share of the day as if it were part of the cadence. */
export function singleDishTargets(daily: DailyTargets, cadence: readonly MealSlot[], slot: MealSlot, priority: TargetPriority): NutritionTargets {
  const withSlot = normalizeSlots([...cadence, slot]);
  const share = slotShares(withSlot.length >= 1 ? withSlot : [slot]).find((s) => s.slot === slot)?.share ?? 1;
  return slotTargets(daily, share, priority);
}

/** Energy implied by macros (Atwater: 4 kcal/g protein and carbs, 9 kcal/g fat). */
export function macroCalories(t: Pick<DailyTargets, "protein_g" | "carbs_g" | "fat_g">): number {
  return t.protein_g * 4 + t.carbs_g * 4 + t.fat_g * 9;
}

export type MacroBalance = { macroKcal: number; deltaPct: number; tone: "ok" | "warn" | "conflict" };

/** Compare the macro-implied energy to the calorie target. >20% is a conflict the backend also flags. */
export function macroBalance(d: DailyTargets): MacroBalance {
  const macroKcal = macroCalories(d);
  const deltaPct = d.calories > 0 ? ((macroKcal - d.calories) / d.calories) * 100 : 0;
  const abs = Math.abs(deltaPct);
  return { macroKcal, deltaPct, tone: abs <= 5 ? "ok" : abs <= 20 ? "warn" : "conflict" };
}

/** Share of energy from each macro, in percent. */
export function energySplit(d: DailyTargets): { p: number; c: number; f: number } {
  const total = macroCalories(d) || 1;
  return { p: (d.protein_g * 4 * 100) / total, c: (d.carbs_g * 4 * 100) / total, f: (d.fat_g * 9 * 100) / total };
}

export const DAILY_LIMITS = {
  calories: { min: 1000, max: 5000, step: 25 },
  protein_g: { min: 30, max: 350, step: 5 },
  carbs_g: { min: 0, max: 700, step: 5 },
  fat_g: { min: 0, max: 250, step: 1 },
} as const;

export type GoalPreset = Extract<HealthGoal, "high_protein" | "weight_management" | "balanced" | "custom">;

/**
 * Starting points only (per person, per day); every value is editable. Each
 * preset's macros sum to within 1% of its calories.
 */
export const GOAL_PRESETS: { value: GoalPreset; label: string; hint: string; daily: DailyTargets | null }[] = [
  { value: "high_protein", label: "Hypertrophy", hint: "Muscle gain", daily: { calories: 2600, protein_g: 180, carbs_g: 290, fat_g: 78 } },
  { value: "weight_management", label: "Fat Loss", hint: "High-volume", daily: { calories: 1700, protein_g: 150, carbs_g: 150, fat_g: 55 } },
  { value: "balanced", label: "Balanced", hint: "Maintenance", daily: { calories: 2100, protein_g: 110, carbs_g: 250, fat_g: 75 } },
  { value: "custom", label: "Custom", hint: "Your numbers", daily: null },
];

export const DEFAULT_DAILY: DailyTargets = GOAL_PRESETS[2].daily!;

export const ZERO: Macros = { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 };

export function sumMacros(list: Macros[]): Macros {
  return list.reduce(
    (a, m) => ({ calories: a.calories + m.calories, protein_g: a.protein_g + m.protein_g, carbs_g: a.carbs_g + m.carbs_g, fat_g: a.fat_g + m.fat_g }),
    { ...ZERO },
  );
}

/** The day's macros, or null when any meal's nutrition is hidden (guests) or missing. */
export function dayTotals(day: DayPlan): Macros | null {
  const list: Macros[] = [];
  for (const m of day.meals) {
    const ps = m.recipe.nutrition?.per_serving;
    if (!ps) return null;
    list.push(ps);
  }
  return sumMacros(list);
}

/** Deviation tone for an actual value against a target: within 10% ok, within 20% near, else off. */
export function deviationTone(actual: number, target: number): "ok" | "near" | "off" {
  if (target <= 0) return "ok";
  const d = Math.abs(actual - target) / target;
  return d <= 0.1 ? "ok" : d <= 0.2 ? "near" : "off";
}

export function cadenceLabel(slots: readonly MealSlot[]): string {
  return normalizeSlots(slots)
    .map((s) => SLOT_LABEL[s])
    .join(" + ");
}

export const fmtInt = (v: number) => Math.round(v).toLocaleString("en-US");
