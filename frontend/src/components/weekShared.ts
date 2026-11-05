import { deviationTone } from "@/lib/mealPlan";
import type { DayPlan, MealSlot } from "@/lib/types";

/** Shown where day totals would be, for visitors who can't see macros. */
export const DAY_LOCK_LABEL = "Sign in to see how each day hits your targets";

export const mealKey = (dayIndex: number, slot: MealSlot) => `${dayIndex}:${slot}`;

export type Tone = ReturnType<typeof deviationTone>;

/** How a day's calories compare with the daily target (see `deviationTone`). */
export const DAY_VERDICT: Record<Tone, string> = { ok: "On target", near: "Within 20%", off: "Off target" };

/** Position in `days` of today's weekday, or 0 when the plan doesn't cover it. */
export function todayIndex(days: DayPlan[], now = new Date()): number {
  const name = now.toLocaleDateString("en-US", { weekday: "long" }).toLowerCase();
  const i = days.findIndex((d) => d.name.toLowerCase() === name);
  return i >= 0 ? i : 0;
}
