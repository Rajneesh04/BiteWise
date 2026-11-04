// Studio-level state that sits on top of `Preferences`: planning mode, meal
// cadence and daily macro targets. Persisted in localStorage.

import { DAILY_LIMITS, DEFAULT_DAILY, MIN_SLOTS, normalizeSlots } from "./mealPlan";
import { hydratePreferences } from "./preferences";
import type { DailyTargets, MealSlot, Menu, Preferences, StoredPlan, TargetPriority, WeekPlan } from "./types";

export type StudioMode = "week" | "single";

export interface StudioState {
  mode: StudioMode;
  mealSlots: MealSlot[];
  daily: DailyTargets;
  priority: TargetPriority;
  /** Slot for single-dish mode. */
  singleSlot: MealSlot;
  /** Free-text wish for the menu ("rajma chawal on Sunday, no fried snacks"). */
  request: string;
}

/** Longest request the backend accepts. */
export const REQUEST_MAX_CHARS = 300;

export const DEFAULT_STUDIO: StudioState = {
  mode: "week",
  mealSlots: ["breakfast", "lunch", "dinner"],
  daily: DEFAULT_DAILY,
  priority: "balance",
  singleSlot: "dinner",
  request: "",
};

const SLOT_VALUES: MealSlot[] = ["breakfast", "lunch", "snack", "dinner"];

const num = (v: unknown, lo: number, hi: number, d: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;

export function hydrateStudio(stored: unknown): StudioState {
  if (!stored || typeof stored !== "object") return DEFAULT_STUDIO;
  const s = stored as Partial<StudioState>;
  const d = DEFAULT_STUDIO;
  const slots = normalizeSlots(Array.isArray(s.mealSlots) ? s.mealSlots.filter((x): x is MealSlot => SLOT_VALUES.includes(x)) : []);
  const daily = (s.daily ?? {}) as Partial<DailyTargets>;
  return {
    mode: s.mode === "single" ? "single" : "week",
    mealSlots: slots.length >= MIN_SLOTS ? slots : d.mealSlots,
    daily: {
      calories: num(daily.calories, DAILY_LIMITS.calories.min, DAILY_LIMITS.calories.max, d.daily.calories),
      protein_g: num(daily.protein_g, DAILY_LIMITS.protein_g.min, DAILY_LIMITS.protein_g.max, d.daily.protein_g),
      carbs_g: num(daily.carbs_g, DAILY_LIMITS.carbs_g.min, DAILY_LIMITS.carbs_g.max, d.daily.carbs_g),
      fat_g: num(daily.fat_g, DAILY_LIMITS.fat_g.min, DAILY_LIMITS.fat_g.max, d.daily.fat_g),
    },
    priority: s.priority === "calories" || s.priority === "protein" ? s.priority : "balance",
    singleSlot: SLOT_VALUES.includes(s.singleSlot as MealSlot) ? (s.singleSlot as MealSlot) : d.singleSlot,
    request: typeof s.request === "string" ? s.request.slice(0, REQUEST_MAX_CHARS) : "",
  };
}

/** The generated week plus the inputs it was generated with (needed for swaps). */
export interface SavedWeek {
  plan: WeekPlan;
  prefs: Preferences;
  studio: StudioState;
  savedAt: string;
}

export interface SavedSingle {
  menu: Menu;
  prefs: Preferences;
  slot: MealSlot;
}

function isRecipeLike(v: unknown): boolean {
  const r = v as { id?: unknown; name?: unknown; ingredients?: unknown; steps?: unknown; nutrition?: { per_serving?: unknown } | null };
  // Nutrition is null for callers who can't see macros; otherwise it must be complete.
  const nutritionOk = r?.nutrition === null || !!r?.nutrition?.per_serving;
  return !!r && typeof r.id === "string" && typeof r.name === "string" && Array.isArray(r.ingredients) && Array.isArray(r.steps) && nutritionOk;
}

/** Structural check for a stored plan; anything malformed is discarded. */
export function isWeekPlan(v: unknown): v is WeekPlan {
  const p = v as WeekPlan;
  return (
    !!p &&
    typeof p.id === "string" &&
    Array.isArray(p.days) &&
    p.days.length > 0 &&
    Array.isArray(p.meal_slots) &&
    p.days.every((d) => Array.isArray(d.meals) && d.meals.every((m) => typeof m.slot === "string" && isRecipeLike(m.recipe)))
  );
}

export function isMenu(v: unknown): v is Menu {
  const m = v as Menu;
  return !!m && typeof m.id === "string" && Array.isArray(m.recipes) && m.recipes.every(isRecipeLike);
}

/**
 * A week stored on the server as the app's SavedWeek. The studio settings it was planned with come
 * from the stored request (falling back to the plan itself, then to `base`).
 */
export function weekFromStored(stored: StoredPlan, base: StudioState, savedAt?: string): SavedWeek | null {
  if (!isWeekPlan(stored?.plan)) return null;
  const req = typeof stored.request === "string" ? { request: stored.request } : (stored.request ?? {});
  const t = { ...stored.plan.daily_targets, ...(req.daily_targets ?? {}) };
  const studio = hydrateStudio({
    ...base,
    mode: "week",
    mealSlots: Array.isArray(req.meal_slots) && req.meal_slots.length ? req.meal_slots : stored.plan.meal_slots,
    daily: { calories: t.calories, protein_g: t.protein_g, carbs_g: t.carbs_g ?? base.daily.carbs_g, fat_g: t.fat_g ?? base.daily.fat_g },
    priority: t.priority ?? base.priority,
    request: typeof req.request === "string" ? req.request : base.request,
  });
  return {
    plan: stored.plan,
    prefs: hydratePreferences(stored.preferences),
    studio,
    savedAt: savedAt ?? stored.updated_at ?? stored.created_at ?? new Date().toISOString(),
  };
}
