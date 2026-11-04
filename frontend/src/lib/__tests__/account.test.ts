import { describe, expect, it } from "vitest";
import { ApiError, isGateError, readWeekStream } from "../api";
import { dayTotals } from "../mealPlan";
import { OFFERS, offerQuestion } from "../offer";
import { DEFAULT_PREFERENCES } from "../preferences";
import { formatResetDate, meterText, usageHint } from "../quota";
import { DEFAULT_STUDIO, isWeekPlan, weekFromStored } from "../studio";
import type { DayPlan, Me, Quota, WeekPlan } from "../types";

const features = { macros: false, pdf: false, export: false, import: false, custom_targets: true, special_requests: true, cuisines: true, ingredient_swaps: true, max_slots: 4 };
const q = (kind: Quota["kind"], limit: number | null, used: number, window: Quota["window"], resets_at: string | null = null): Quota => ({
  kind,
  limit,
  used,
  remaining: limit === null ? null : limit - used,
  window,
  resets_at,
});
const guest: Me = { user: null, tier: "guest", features, quotas: [q("week", 1, 0, "lifetime"), q("dish", 3, 1, "day")] };
const member: Me = {
  user: { email: "a@b.c", name: "A", picture: null },
  tier: "member",
  features: { ...features, macros: true },
  quotas: [q("week", 4, 1, "30d", "2026-12-01T05:00:00Z"), q("meal_swap", 40, 40, "30d", "2026-12-03T05:00:00Z")],
};

describe("usage wording", () => {
  it("hints under the generate button", () => {
    expect(usageHint(guest, "week")).toBe("1 free week · no sign-in needed");
    expect(usageHint({ ...guest, quotas: [q("week", 1, 1, "lifetime")] }, "week")).toBe("Free weeks used · sign in for more");
    expect(usageHint(guest, "dish")).toBe("2 free dishes today · no sign-in needed");
    expect(usageHint(member, "week")).toBe("3 of 4 weeks left this month");
    expect(usageHint(member, "meal_swap")).toBe("No meal swaps left this month · more on 3 Dec");
    expect(usageHint({ ...member, tier: "admin", quotas: [q("week", null, 9, "30d")] }, "week")).toBeNull();
    expect(usageHint(null, "week")).toBeNull();
  });

  it("labels meters and reset dates", () => {
    expect(meterText(q("week", 4, 1, "30d"))).toBe("3 of 4 weeks left this month");
    expect(meterText(q("dish", null, 5, "day"))).toBe("Unlimited dishes");
    expect(meterText(q("substitution", 3, 3, "day"))).toBe("0 of 3 ingredient swaps left today");
    expect(formatResetDate("2026-12-01T20:00:00Z")).toBe("2 Dec");
    expect(formatResetDate(null)).toBeNull();
  });

  it("asks about the paid offer per quota", () => {
    expect(offerQuestion(OFFERS.week)).toBe("Would you pay ₹99 for 3 more weeks?");
  });
});

describe("gate errors", () => {
  it("carry the feature and quota from the error body and stream", async () => {
    const quota = { kind: "week", limit: 1, used: 1, window: "lifetime", resets_at: null } as const;
    const e = ApiError.fromBody(403, { code: "sign_in_required", message: "Sign in", quota });
    expect(e.quota).toEqual(quota);
    expect(isGateError(e)).toBe(true);
    expect(isGateError(new ApiError("x", 500, "backend_unavailable"))).toBe(false);
    const line = JSON.stringify({ type: "error", status: 429, error: { code: "quota_exceeded", message: "Used up", quota } });
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(line + "\n"));
        c.close();
      },
    });
    await expect(readWeekStream(body)).rejects.toMatchObject({ code: "quota_exceeded", status: 429, quota });
  });
});

const lockedPlan = {
  id: "wk1",
  meal_slots: ["lunch", "dinner"],
  slot_shares: [],
  daily_targets: { calories: 1800, protein_g: 120, carbs_g: 200, fat_g: 60, priority: "protein" },
  warnings: [],
  locked: ["macros"],
  days: [
    {
      index: 0,
      name: "Monday",
      meals: [
        { slot: "lunch", share: 0.5, targets: {}, repeat: false, recipe: { id: "r1", name: "Dal", ingredients: [], steps: [], nutrition: null, target_check: null } },
      ],
    },
  ],
} as unknown as WeekPlan;

describe("locked plans", () => {
  it("are valid plans without nutrition, and have no day totals", () => {
    expect(isWeekPlan(lockedPlan)).toBe(true);
    expect(dayTotals(lockedPlan.days[0] as DayPlan)).toBeNull();
    const broken = { ...lockedPlan, days: [{ ...lockedPlan.days[0], meals: [{ ...lockedPlan.days[0].meals[0], recipe: { ...lockedPlan.days[0].meals[0].recipe, nutrition: {} } }] }] };
    expect(isWeekPlan(broken)).toBe(false);
  });

  it("map a stored plan back to studio settings", () => {
    const w = weekFromStored(
      { plan: lockedPlan, preferences: DEFAULT_PREFERENCES, request: { daily_targets: lockedPlan.daily_targets, meal_slots: ["lunch", "dinner"], request: "no fried food" }, created_at: "2026-11-04T10:00:00Z" },
      DEFAULT_STUDIO,
    );
    expect(w?.studio.mealSlots).toEqual(["lunch", "dinner"]);
    expect(w?.studio.daily).toEqual({ calories: 1800, protein_g: 120, carbs_g: 200, fat_g: 60 });
    expect(w?.studio.priority).toBe("protein");
    expect(w?.studio.request).toBe("no fried food");
    expect(w?.savedAt).toBe("2026-11-04T10:00:00Z");
    // The backend stores the wish as plain text.
    expect(weekFromStored({ plan: lockedPlan, preferences: DEFAULT_PREFERENCES, request: "rajma on Sunday" }, DEFAULT_STUDIO)?.studio.request).toBe("rajma on Sunday");
    // Without a stored request the plan itself is enough.
    expect(weekFromStored({ plan: lockedPlan, preferences: DEFAULT_PREFERENCES, request: null }, DEFAULT_STUDIO)?.studio.mealSlots).toEqual(["lunch", "dinner"]);
  });
});
