// Weekly grocery aggregation. Quantities in a recipe are for all of its
// servings, so totals here are what the household buys for the week.

import type { IngredientCategory, MealSlot, Recipe, RecipeIngredient, Unit, WeekPlan } from "./types";

export type GroceryGroupId = "produce" | "proteins" | "dairy" | "grains" | "spices" | "pantry";

export const GROCERY_GROUPS: { id: GroceryGroupId; title: string }[] = [
  { id: "produce", title: "Produce" },
  { id: "proteins", title: "Proteins" },
  { id: "dairy", title: "Dairy & Plant Milk" },
  { id: "grains", title: "Grains" },
  { id: "spices", title: "Spices" },
  { id: "pantry", title: "Pantry & Oils" },
];

const CATEGORY_GROUP: Record<IngredientCategory, GroceryGroupId> = {
  vegetable: "produce",
  aromatic: "produce",
  fruit: "produce",
  herb: "produce",
  protein: "proteins",
  legume: "proteins",
  dairy: "dairy",
  grain: "grains",
  spice: "spices",
  fat: "pantry",
  condiment: "pantry",
  nut: "pantry",
  seed: "pantry",
};

const KEYWORDS: [GroceryGroupId, string[]][] = [
  ["dairy", ["milk", "paneer", "yogurt", "curd", "cheese", "feta", "butter", "ghee", "cream"]],
  ["proteins", ["chicken", "salmon", "tofu", "tempeh", "chickpea", "lentil", "dal", "egg", "soy", "turkey", "fish", "shrimp", "prawn", "tuna", "bean", "edamame"]],
  ["grains", ["rice", "quinoa", "pasta", "bread", "tortilla", "roti", "oat", "couscous", "noodle", "flour"]],
  ["spices", ["masala", "cumin", "turmeric", "chili powder", "chilli powder", "pepper powder", "black pepper", "paprika", "oregano", "seeds", "salt"]],
  ["produce", ["spinach", "tomato", "onion", "garlic", "ginger", "lemon", "lime", "cucumber", "pepper", "carrot", "coriander", "mint", "broccoli", "potato", "chili", "chilli", "avocado", "lettuce", "mushroom", "cauliflower", "zucchini", "kale", "cabbage", "basil", "banana", "apple", "peas", "corn"]],
];

/** Plant milks belong with dairy for shopping even though the dataset files coconut milk under fats. */
export function groupFor(ing: Pick<RecipeIngredient, "name" | "category">): GroceryGroupId {
  const n = ing.name.toLowerCase();
  if (/\b(coconut|soy|almond|oat) milk\b/.test(n)) return "dairy";
  if (ing.category) return CATEGORY_GROUP[ing.category];
  for (const [g, words] of KEYWORDS) if (words.some((w) => n.includes(w))) return g;
  return "pantry";
}

type Bucket = "g" | "ml" | "tsp" | "cup" | "piece" | "pinch";

function bucket(q: number, unit: Unit): [Bucket, number] {
  switch (unit) {
    case "kg":
      return ["g", q * 1000];
    case "l":
      return ["ml", q * 1000];
    case "tbsp":
      return ["tsp", q * 3];
    default:
      return [unit, q];
  }
}

export interface GroceryItem {
  id: string;
  name: string;
  group: GroceryGroupId;
  amounts: Partial<Record<Bucket, number>>;
  /** Number of meals using it this week. */
  uses: number;
  days: number[];
  slots: MealSlot[];
  pantryStaple: boolean;
  /** The person listed it as on hand. */
  onHand: boolean;
}

export interface GroceryGroup {
  id: GroceryGroupId;
  title: string;
  items: GroceryItem[];
}

export interface GroceryList {
  groups: GroceryGroup[];
  itemCount: number;
  mealCount: number;
}

const PIECE_WORDS: Record<string, [string, string]> = {
  garlic: ["clove", "cloves"],
  eggs: ["egg", "eggs"],
  "whole wheat bread": ["slice", "slices"],
  "wheat tortilla": ["wrap", "wraps"],
};

const trim = (v: number, dp = 1) => {
  const f = 10 ** dp;
  return String(Math.round(v * f) / f);
};

function spoons(tsp: number): string {
  if (tsp >= 3) {
    const tbsp = Math.round((tsp / 3) * 2) / 2;
    return `${trim(tbsp)} tbsp`;
  }
  const q = Math.round(tsp * 4) / 4;
  return `${trim(q, 2)} tsp`;
}

/** Human quantity for a grocery item, e.g. "1.4 kg", "12 cloves", "2 tbsp + 3 pieces". */
export function formatAmounts(item: Pick<GroceryItem, "name" | "amounts">): string {
  const a = item.amounts;
  const parts: string[] = [];
  if (a.g) parts.push(a.g >= 1000 ? `${trim(a.g / 1000, 2)} kg` : `${Math.round(a.g)} g`);
  if (a.ml) parts.push(a.ml >= 1000 ? `${trim(a.ml / 1000, 2)} l` : `${Math.round(a.ml)} ml`);
  if (a.cup) parts.push(`${trim(a.cup, 2)} cup`);
  if (a.tsp) parts.push(spoons(a.tsp));
  if (a.piece) {
    const n = Math.ceil(a.piece * 2) / 2;
    const words = PIECE_WORDS[item.name];
    parts.push(words ? `${trim(n)} ${n === 1 ? words[0] : words[1]}` : `× ${trim(n)}`);
  }
  if (a.pinch) parts.push(`${Math.ceil(a.pinch)} pinch`);
  return parts.join(" + ");
}

export interface MealRef {
  recipe: Recipe;
  dayIndex: number;
  slot: MealSlot;
}

export function mealsOf(plan: WeekPlan): MealRef[] {
  return plan.days.flatMap((d) => d.meals.map((m) => ({ recipe: m.recipe, dayIndex: d.index, slot: m.slot })));
}

/** Aggregate every ingredient across the plan, grouped for the shop. */
export function buildGroceryList(meals: MealRef[], onHand: string[]): GroceryList {
  const have = new Set(onHand.map((s) => s.trim().toLowerCase()));
  const map = new Map<string, GroceryItem>();
  for (const { recipe, dayIndex, slot } of meals) {
    for (const ing of recipe.ingredients) {
      const name = (ing.nutrition_match ?? ing.name).toLowerCase();
      let item = map.get(name);
      if (!item) {
        item = {
          id: name,
          name,
          group: groupFor({ name, category: ing.category }),
          amounts: {},
          uses: 0,
          days: [],
          slots: [],
          pantryStaple: ing.pantry_staple,
          onHand: have.has(name) || have.has(ing.name.toLowerCase()),
        };
        map.set(name, item);
      }
      const [b, q] = bucket(ing.quantity, ing.unit);
      item.amounts[b] = (item.amounts[b] ?? 0) + q;
      item.uses += 1;
      if (!item.days.includes(dayIndex)) item.days.push(dayIndex);
      if (!item.slots.includes(slot)) item.slots.push(slot);
    }
  }
  const items = [...map.values()];
  const groups = GROCERY_GROUPS.map((g) => ({
    ...g,
    items: items
      .filter((i) => i.group === g.id)
      .sort((a, b) => Number(a.pantryStaple) - Number(b.pantryStaple) || b.uses - a.uses || a.name.localeCompare(b.name)),
  })).filter((g) => g.items.length > 0);
  return { groups, itemCount: items.length, mealCount: meals.length };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Batch-prep suggestions derived from the aggregated list. Rule-based and
 * deliberately generic: no shelf-life claims.
 */
export function batchPrepTips(list: GroceryList): string[] {
  const all = list.groups.flatMap((g) => g.items);
  const tips: string[] = [];
  const grams = (i: GroceryItem) => i.amounts.g ?? 0;

  // Only grains that are boiled ahead; oats, bread and wraps are not batch-cooked.
  const cookable = /rice|quinoa|couscous|pasta|noodle/;
  const grains = all.filter((i) => i.group === "grains" && cookable.test(i.name) && i.uses >= 3 && grams(i) > 0).sort((a, b) => b.uses - a.uses);
  for (const g of grains.slice(0, 2)) {
    tips.push(`${cap(g.name)} is in ${g.uses} meals. Cook the ${formatAmounts(g)} (dry weight) in two batches, early week and midweek, and refrigerate promptly.`);
  }
  const legumes = all.filter((i) => /lentil|dal|chickpea|bean/.test(i.name) && i.uses >= 2);
  if (legumes.length) {
    tips.push(`Portion the ${legumes.map((l) => `${formatAmounts(l)} ${l.name}`).join(", ")} into per-meal bags so each dish starts measured.`);
  }
  const aromatics = all.filter((i) => ["onion", "garlic", "ginger"].includes(i.name) && i.uses >= 3);
  if (aromatics.length) {
    tips.push(`Prep aromatics once: ${aromatics.map((a) => `${formatAmounts(a)} ${a.name}`).join(", ")} across the week. Chop the first half-week's share and keep it airtight in the fridge.`);
  }
  const MEAT = ["chicken breast", "chicken thigh", "salmon", "shrimp"];
  const proteins = all.filter((i) => ["paneer", "tofu", "tempeh", "soy chunks", ...MEAT].includes(i.name) && i.uses >= 2);
  for (const p of proteins.slice(0, 2)) {
    tips.push(
      MEAT.includes(p.name)
        ? `${cap(p.name)}: ${formatAmounts(p)} over ${p.uses} meals. Portion it on shopping day and freeze the later-week portions.`
        : `${cap(p.name)}: ${formatAmounts(p)} over ${p.uses} meals. Portion it into labelled containers on shopping day.`,
    );
  }
  const greens = all.filter((i) => ["spinach", "kale", "lettuce", "fresh coriander", "fresh mint", "fresh basil"].includes(i.name));
  if (greens.length) {
    tips.push(`Wash and dry ${greens.map((g) => g.name).join(", ")} as soon as you're home, and schedule the leafy dishes early in the week.`);
  }
  if (tips.length === 0) tips.push("Shop once for the week, then prep the first two days' vegetables the same evening.");
  return tips.slice(0, 6);
}

/** Up to `n` most significant ingredient lines (by weight/volume), skipping staples. */
export function keyIngredients(recipe: Recipe, n = 3): RecipeIngredient[] {
  const score = (i: RecipeIngredient) => {
    const [b, q] = bucket(i.quantity, i.unit);
    const base = b === "g" || b === "ml" ? q : b === "piece" ? 40 * q : 0;
    // Garlic, ginger and chilies are small by weight; don't let piece counts promote them.
    return i.category === "aromatic" || i.category === "herb" ? Math.min(base, 10) : base;
  };
  return recipe.ingredients
    .filter((i) => !i.pantry_staple && i.category !== "spice")
    .sort((a, b) => score(b) - score(a))
    .slice(0, n);
}
