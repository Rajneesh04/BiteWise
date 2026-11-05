import { describe, expect, it } from "vitest";
import {
  DEFAULT_PREFERENCES,
  QUICK_DIETS,
  defaultPantry,
  hydratePreferences,
  isDefaultPantry,
  quickDiet,
  withDiet,
  withExclusions,
} from "../preferences";

describe("default pantry", () => {
  it("a fresh visitor starts with the everyday pantry for the default diet", () => {
    expect(DEFAULT_PREFERENCES.diet).toBe("no_preference");
    expect(DEFAULT_PREFERENCES.ingredients).toEqual(defaultPantry("no_preference"));
    expect(DEFAULT_PREFERENCES.ingredients).toHaveLength(34);
    expect(hydratePreferences(null).ingredients).toHaveLength(34);
  });

  it("stored preferences without ingredients get the pantry for their diet and exclusions", () => {
    const p = hydratePreferences({ diet: "vegan", ingredients: [], allergies: ["peanuts"] });
    expect(p.ingredients).toEqual(defaultPantry("vegan", ["peanuts"]));
    expect(p.ingredients).not.toContain("paneer");
    expect(p.ingredients).not.toContain("peanuts");
  });

  it("stored ingredients are kept as they are", () => {
    expect(hydratePreferences({ ingredients: ["tofu"] }).ingredients).toEqual(["tofu"]);
  });

  it("recognises the untouched pantry in any order and case", () => {
    const d = defaultPantry("vegetarian");
    expect(isDefaultPantry([...d].reverse().map((x) => x.toUpperCase()), "vegetarian")).toBe(true);
    expect(isDefaultPantry(d.slice(1), "vegetarian")).toBe(false);
    expect(isDefaultPantry([...d, "tofu"], "vegetarian")).toBe(false);
    expect(isDefaultPantry(d, "no_preference")).toBe(false);
    expect(isDefaultPantry([], "vegetarian")).toBe(false);
  });

  it("changing diet refreshes an untouched pantry", () => {
    const veg = withDiet(DEFAULT_PREFERENCES, "vegetarian");
    expect(veg.diet).toBe("vegetarian");
    expect(veg.ingredients).toEqual(defaultPantry("vegetarian"));
    expect(veg.ingredients).not.toContain("eggs");
    expect(withDiet(veg, "eggetarian").ingredients).toContain("eggs");
    expect(withDiet(veg, "vegan").ingredients).not.toContain("paneer");
  });

  it("changing diet keeps a pantry the visitor edited", () => {
    const edited = { ...DEFAULT_PREFERENCES, ingredients: ["paneer", "spinach"] };
    expect(withDiet(edited, "vegan").ingredients).toEqual(["paneer", "spinach"]);
    const cleared = { ...DEFAULT_PREFERENCES, ingredients: [] };
    expect(withDiet(cleared, "vegan").ingredients).toEqual([]);
  });

  it("exclusions drop items from an untouched pantry only", () => {
    const p = withExclusions(DEFAULT_PREFERENCES, { allergies: ["dairy"] });
    expect(p.allergies).toEqual(["dairy"]);
    expect(p.ingredients.some((i) => ["paneer", "curd", "ghee", "milk"].includes(i))).toBe(false);
    // Still recognised as untouched, so a later diet change keeps following.
    expect(isDefaultPantry(p.ingredients, p.diet, p.allergies)).toBe(true);
    const edited = { ...DEFAULT_PREFERENCES, ingredients: ["paneer"] };
    expect(withExclusions(edited, { avoid: ["paneer"] }).ingredients).toEqual(["paneer"]);
  });
});

describe("quick diets", () => {
  it("cover every diet but the high-protein variant, which shows as Veg", () => {
    expect(QUICK_DIETS.map((d) => d.value).sort()).toEqual(["eggetarian", "no_preference", "vegan", "vegetarian"]);
    expect(quickDiet("high_protein_veg")).toBe("vegetarian");
    expect(quickDiet("vegan")).toBe("vegan");
  });
});
