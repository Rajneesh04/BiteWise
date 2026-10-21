import { beforeEach, describe, expect, it } from "vitest";
import { ApiError, toApiError } from "../api";
import { formatQuantity } from "../format";
import { assignImages, recipeImage } from "../images";
import { DEFAULT_PREFERENCES, addTerms, hydratePreferences, parseTerms } from "../preferences";
import { STORAGE_KEYS, loadPreferences, loadSaved, removeSaved, saveRecipe, storePreferences, updateSaved } from "../storage";
import type { Recipe } from "../types";

const recipe = (id: string, name = `Recipe ${id}`): Recipe =>
  ({
    id,
    name,
    description: "",
    cuisine: "Indian",
    servings: 2,
    prep_minutes: 5,
    cook_minutes: 10,
    ingredients: [{ name: "rice", quantity: 100, unit: "g", pantry_staple: false, needs_shopping: false, nutrition_match: "basmati rice" }],
    steps: ["a", "b", "c"],
    match_reasons: [],
    substitutions: [],
    nutrition: { per_serving: { calories: 300, protein_g: 10, carbs_g: 50, fat_g: 5 }, total: { calories: 600, protein_g: 20, carbs_g: 100, fat_g: 10 }, servings: 2, status: "verified", is_estimate: true, unverified_ingredients: [], notes: [] },
    target_check: { status: "on_target", calories_delta_pct: 0, protein_delta_g: 0, explanations: [] },
    safety: { allergen_status: "not_applicable", diet_verified: true, notes: [] },
    source: { mode: "demo", provider: "demo", model: "x" },
  }) as Recipe;

describe("ingredient terms", () => {
  it("splits, trims and dedupes", () => {
    expect(parseTerms(" paneer, spinach\nRice ; rice ,, ")).toEqual(["paneer", "spinach", "Rice"]);
  });
  it("adds without duplicates", () => {
    expect(addTerms(["Paneer"], "paneer, tofu")).toEqual(["Paneer", "tofu"]);
  });
});

describe("preferences hydration", () => {
  it("returns defaults for missing data", () => {
    expect(hydratePreferences(null)).toEqual(DEFAULT_PREFERENCES);
  });
  it("clamps and sanitizes tampered values", () => {
    const p = hydratePreferences({
      ingredients: ["rice", 5 as unknown as string],
      targets: { calories: 5000, protein_g: -3, carbs_g: 80, fat_g: null, priority: "nope" as never },
      max_cook_minutes: 15 as never,
      servings: 99,
      diet: "carnivore" as never,
    });
    expect(p.ingredients).toEqual(["rice"]);
    expect(p.targets).toEqual({ calories: 1000, protein_g: 10, carbs_g: 80, fat_g: null, priority: "balance" });
    expect(p.max_cook_minutes).toBe(20);
    expect(p.servings).toBe(8);
    expect(p.diet).toBe("no_preference");
  });
});

describe("saved recipe storage", () => {
  beforeEach(() => localStorage.clear());

  it("persists saves and survives a reload (re-read from storage)", () => {
    let list = saveRecipe([], recipe("a"));
    list = saveRecipe(list, recipe("b"));
    expect(loadSaved().map((s) => s.recipe.id)).toEqual(["b", "a"]);
    removeSaved(list, "a");
    expect(loadSaved().map((s) => s.recipe.id)).toEqual(["b"]);
  });

  it("re-saving moves to top without duplicating; update keeps position", () => {
    let list = saveRecipe([], recipe("a"));
    list = saveRecipe(list, recipe("b"));
    list = saveRecipe(list, recipe("a"));
    expect(list.map((s) => s.recipe.id)).toEqual(["a", "b"]);
    list = updateSaved(list, recipe("b", "Renamed"));
    expect(loadSaved()[1].recipe.name).toBe("Renamed");
    expect(updateSaved(list, recipe("zzz"))).toBe(list);
  });

  it("ignores corrupt or foreign data", () => {
    localStorage.setItem(STORAGE_KEYS.SAVED_KEY, "{not json");
    expect(loadSaved()).toEqual([]);
    localStorage.setItem(STORAGE_KEYS.SAVED_KEY, JSON.stringify([{ recipe: { id: 1 } }, { recipe: recipe("ok"), savedAt: "" }]));
    expect(loadSaved().map((s) => s.recipe.id)).toEqual(["ok"]);
  });

  it("round-trips preferences", () => {
    storePreferences({ ...DEFAULT_PREFERENCES, ingredients: ["tofu"] });
    expect(loadPreferences()?.ingredients).toEqual(["tofu"]);
  });
});

describe("images", () => {
  it("never matches 'egg' inside 'veggie'", () => {
    expect(recipeImage("Hummus Veggie Wrap", "Mediterranean")).not.toBe(recipeImage("Egg Bhurji", "Indian"));
  });
  it("assigns unique, stable images", () => {
    const a = { id: "1", name: "Palak Paneer", cuisine: "Indian" };
    const b = { id: "2", name: "Paneer Tikka", cuisine: "Indian" };
    const c = { id: "3", name: "Chana Masala", cuisine: "Indian" };
    const first = assignImages({}, [a, b, c]);
    expect(new Set(Object.values(first)).size).toBe(3);
    const d = { id: "4", name: "Soya Keema", cuisine: "Indian" };
    const second = assignImages(first, [a, d, c]);
    expect(second["1"]).toBe(first["1"]);
    expect(second["3"]).toBe(first["3"]);
    expect(new Set(Object.values(second)).size).toBe(3);
  });
});

describe("api errors", () => {
  it("parses structured errors", async () => {
    const res = new Response(JSON.stringify({ error: { code: "invalid_input", message: "Fix it", fields: [{ field: "servings", message: "bad" }] } }), { status: 422 });
    const e = await toApiError(res);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.code).toBe("invalid_input");
    expect(e.fields[0].field).toBe("servings");
  });
  it("explains an unreachable backend", async () => {
    const e = await toApiError(new Response("Internal Server Error", { status: 500 }));
    expect(e.code).toBe("backend_unavailable");
  });
});

describe("format", () => {
  it("formats kitchen quantities", () => {
    expect(formatQuantity(0.5, "piece")).toBe("½");
    expect(formatQuantity(1.25, "tsp")).toBe("1¼ tsp");
    expect(formatQuantity(120, "g")).toBe("120 g");
    expect(formatQuantity(3, "piece")).toBe("3");
  });
});
