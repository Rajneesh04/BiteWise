import { beforeEach, describe, expect, it } from "vitest";
import { batchPrepTips, buildGroceryList, formatAmounts, groupFor, keyIngredients, mealsOf } from "../grocery";
import { GOAL_PRESETS, macroBalance, normalizeSlots, sharePercents, singleDishTargets, slotShares, slotTargets } from "../mealPlan";
import { loadGroceryChecks, loadStudio, loadWeek, storeGroceryChecks, storeStudio, storeWeek, STORAGE_KEYS } from "../storage";
import { DEFAULT_STUDIO, hydrateStudio } from "../studio";
import { DEFAULT_PREFERENCES } from "../preferences";
import type { MealSlot, Recipe, RecipeIngredient, WeekPlan } from "../types";

const ing = (name: string, quantity: number, unit: RecipeIngredient["unit"], category: RecipeIngredient["category"] = null, pantry = false): RecipeIngredient => ({
  name,
  quantity,
  unit,
  pantry_staple: pantry,
  needs_shopping: false,
  nutrition_match: name,
  category,
});

const recipe = (id: string, ingredients: RecipeIngredient[], kcal = 500): Recipe =>
  ({
    id,
    name: `Dish ${id}`,
    description: "",
    cuisine: "Indian",
    servings: 2,
    prep_minutes: 5,
    cook_minutes: 10,
    ingredients,
    steps: ["a", "b", "c"],
    match_reasons: [],
    substitutions: [],
    nutrition: { per_serving: { calories: kcal, protein_g: 30, carbs_g: 50, fat_g: 15 }, total: { calories: kcal * 2, protein_g: 60, carbs_g: 100, fat_g: 30 }, servings: 2, status: "verified", is_estimate: true, unverified_ingredients: [], notes: [] },
    target_check: { status: "on_target", calories_delta_pct: 0, protein_delta_g: 0, explanations: [] },
    safety: { allergen_status: "not_applicable", diet_verified: true, notes: [] },
    source: { mode: "demo", provider: "demo", model: "x" },
  }) as Recipe;

const daily = { calories: 2100, protein_g: 110, carbs_g: 250, fat_g: 75 };

describe("meal cadence", () => {
  it("normalizes order and removes duplicates", () => {
    expect(normalizeSlots(["dinner", "lunch", "dinner", "snack"])).toEqual(["lunch", "snack", "dinner"]);
  });
  it("matches the backend weights (25/35/15/30)", () => {
    const s = slotShares(["lunch", "snack", "dinner"]);
    expect(s.map((x) => x.share)).toEqual([35 / 80, 15 / 80, 30 / 80]);
  });
  it("percentages always add to 100", () => {
    for (const slots of [["lunch", "dinner"], ["breakfast", "lunch", "dinner"], ["breakfast", "lunch", "snack", "dinner"], ["breakfast", "snack"]] as MealSlot[][]) {
      const p = sharePercents(slots);
      expect(Object.values(p).reduce((a, b) => a + b, 0)).toBe(100);
    }
  });
  it("slot targets add back up to the daily targets", () => {
    const parts = slotShares(["breakfast", "lunch", "snack", "dinner"]).map((s) => slotTargets(daily, s.share));
    expect(Math.abs(parts.reduce((a, t) => a + t.calories, 0) - 2100)).toBeLessThanOrEqual(2);
    expect(Math.abs(parts.reduce((a, t) => a + t.protein_g, 0) - 110)).toBeLessThan(0.3);
  });
  it("single dish uses its share within the cadence", () => {
    const t = singleDishTargets(daily, ["lunch", "dinner"], "dinner", "balance");
    expect(t.calories).toBe(Math.round((2100 * 30) / 65));
    const withBreakfast = singleDishTargets(daily, ["lunch", "dinner"], "breakfast", "balance");
    expect(withBreakfast.calories).toBe(Math.round((2100 * 25) / 90));
  });
});

describe("macro math", () => {
  it("uses Atwater factors 4/4/9", () => {
    expect(macroBalance({ calories: 2000, protein_g: 100, carbs_g: 250, fat_g: 50 }).macroKcal).toBe(400 + 1000 + 450);
  });
  it("flags small, medium and conflicting gaps", () => {
    expect(macroBalance({ calories: 2100, protein_g: 110, carbs_g: 250, fat_g: 75 }).tone).toBe("ok");
    expect(macroBalance({ calories: 2100, protein_g: 110, carbs_g: 200, fat_g: 60 }).tone).toBe("warn");
    expect(macroBalance({ calories: 1200, protein_g: 200, carbs_g: 300, fat_g: 80 }).tone).toBe("conflict");
  });
  it("every preset is internally consistent", () => {
    for (const g of GOAL_PRESETS) if (g.daily) expect(macroBalance(g.daily).tone).toBe("ok");
  });
});

describe("grocery aggregation", () => {
  const plan: WeekPlan = {
    id: "p1",
    meal_slots: ["lunch", "dinner"],
    slot_shares: [],
    daily_targets: { ...daily, priority: "balance" },
    source: { mode: "demo", provider: "demo", model: "x" },
    warnings: [],
    days: [0, 1, 2].map((i) => ({
      index: i,
      name: ["Monday", "Tuesday", "Wednesday"][i],
      meals: [
        {
          slot: "lunch",
          share: 0.54,
          targets: { calories: 1130, protein_g: 59, carbs_g: 135, fat_g: 40, priority: "balance" },
          repeat: false,
          recipe: recipe(`l${i}`, [ing("basmati rice", 150, "g", "grain"), ing("onion", 0.1, "kg", "vegetable"), ing("garlic", 2, "piece", "aromatic"), ing("salt", 0.5, "tsp", "spice", true)]),
        },
        {
          slot: "dinner",
          share: 0.46,
          targets: { calories: 970, protein_g: 51, carbs_g: 115, fat_g: 35, priority: "balance" },
          repeat: false,
          recipe: recipe(`d${i}`, [ing("paneer", 120, "g", "protein"), ing("coconut milk", 100, "ml", "fat"), ing("vegetable oil", 1, "tbsp", "fat", true), ing("onion", 50, "g", "vegetable")]),
        },
      ],
    })),
  };

  it("sums across days and normalizes units", () => {
    const list = buildGroceryList(mealsOf(plan), ["paneer"]);
    const all = list.groups.flatMap((g) => g.items);
    const onion = all.find((i) => i.name === "onion")!;
    expect(onion.amounts.g).toBeCloseTo(3 * 100 + 3 * 50);
    expect(onion.uses).toBe(6);
    expect(formatAmounts(all.find((i) => i.name === "garlic")!)).toBe("6 cloves");
    expect(formatAmounts(all.find((i) => i.name === "vegetable oil")!)).toBe("3 tbsp");
    expect(formatAmounts(all.find((i) => i.name === "basmati rice")!)).toBe("450 g");
    expect(all.find((i) => i.name === "paneer")!.onHand).toBe(true);
    expect(list.mealCount).toBe(6);
  });
  it("groups into shopping categories, plant milks with dairy", () => {
    const list = buildGroceryList(mealsOf(plan), []);
    const byName = Object.fromEntries(list.groups.flatMap((g) => g.items.map((i) => [i.name, g.id])));
    expect(byName).toMatchObject({ onion: "produce", garlic: "produce", paneer: "proteins", "basmati rice": "grains", salt: "spices", "coconut milk": "dairy", "vegetable oil": "pantry" });
    expect(groupFor({ name: "oat milk", category: null })).toBe("dairy");
    expect(groupFor({ name: "mystery greens", category: null })).toBe("pantry");
  });
  it("derives batch-prep tips from the list", () => {
    const tips = batchPrepTips(buildGroceryList(mealsOf(plan), []));
    expect(tips.some((t) => t.startsWith("Basmati rice is in 3 meals"))).toBe(true);
    expect(tips.some((t) => t.includes("freeze"))).toBe(false);
  });
  it("key ingredients skip staples and rank by weight", () => {
    const r = recipe("x", [ing("salt", 1, "tsp", "spice", true), ing("garlic", 6, "piece", "aromatic"), ing("paneer", 200, "g", "protein"), ing("spinach", 150, "g", "vegetable")]);
    expect(keyIngredients(r, 2).map((i) => i.name)).toEqual(["paneer", "spinach"]);
  });
});

describe("studio persistence", () => {
  beforeEach(() => localStorage.clear());
  it("falls back to defaults and enforces two meals", () => {
    expect(hydrateStudio(null)).toEqual(DEFAULT_STUDIO);
    const s = hydrateStudio({ mode: "single", mealSlots: ["dinner", "bogus"], daily: { calories: 99999, protein_g: 120 }, singleSlot: "snack" });
    expect(s.mode).toBe("single");
    expect(s.mealSlots).toEqual(DEFAULT_STUDIO.mealSlots);
    expect(s.daily.calories).toBe(5000);
    expect(s.daily.protein_g).toBe(120);
    expect(s.singleSlot).toBe("snack");
  });
  it("round-trips studio, plan and grocery checks", () => {
    storeStudio({ ...DEFAULT_STUDIO, mealSlots: ["lunch", "snack", "dinner"] });
    expect(loadStudio().mealSlots).toEqual(["lunch", "snack", "dinner"]);
    const plan = {
      id: "w1",
      meal_slots: ["lunch", "dinner"],
      slot_shares: [],
      daily_targets: { ...daily, priority: "balance" },
      source: { mode: "demo", provider: "demo", model: "x" },
      warnings: [],
      days: [{ index: 0, name: "Monday", meals: [{ slot: "lunch", share: 1, targets: { calories: 1, protein_g: 1, carbs_g: 1, fat_g: 1, priority: "balance" }, repeat: false, recipe: recipe("a", []) }] }],
    } as WeekPlan;
    storeWeek({ plan, prefs: DEFAULT_PREFERENCES, studio: DEFAULT_STUDIO, savedAt: "2026-10-23T00:00:00Z" });
    expect(loadWeek()?.plan.id).toBe("w1");
    storeGroceryChecks("w1", ["onion"]);
    expect(loadGroceryChecks("w1")).toEqual(["onion"]);
    expect(loadGroceryChecks("other-plan")).toEqual([]);
    storeWeek(null);
    expect(loadWeek()).toBeNull();
  });
  it("discards a corrupt stored plan", () => {
    localStorage.setItem(STORAGE_KEYS.WEEK_KEY, JSON.stringify({ plan: { id: "x", days: "nope" }, prefs: {} }));
    expect(loadWeek()).toBeNull();
    localStorage.setItem(STORAGE_KEYS.WEEK_KEY, "{not json");
    expect(loadWeek()).toBeNull();
  });
});
