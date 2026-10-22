import type { Recipe, Unit } from "./types";

export interface DayUsage {
  dayIndex: number;
  dayName: string;
  recipeName: string;
}

export type GroceryDepartment = "produce" | "protein" | "dairy" | "grains" | "pantry";

export interface ConsolidatedItem {
  id: string;
  name: string;
  totalQuantity: number;
  unit: Unit;
  pantryStaple: boolean;
  inPantry: boolean;
  department: GroceryDepartment;
  daysUsed: DayUsage[];
}

export interface DepartmentGroup {
  id: GroceryDepartment;
  title: string;
  emoji: string;
  items: ConsolidatedItem[];
}

export interface WeeklyGrocerySummary {
  totalItemsCount: number;
  stockedPantryCount: number;
  toBuyCount: number;
  pantryEfficiencyPct: number;
  departments: DepartmentGroup[];
}

const PRODUCE_KEYWORDS = [
  "spinach", "tomato", "onion", "garlic", "ginger", "lemon", "lime", "cucumber",
  "bell pepper", "pepper", "carrot", "coriander", "cilantro", "mint", "broccoli",
  "sweet potato", "potato", "chili", "chilli", "avocado", "lettuce", "mushroom",
  "cauliflower", "zucchini", "kale", "cabbage", "herb", "basil", "parsley"
];

const PROTEIN_KEYWORDS = [
  "chicken", "salmon", "tofu", "chickpea", "lentil", "dal", "egg", "soya",
  "turkey", "beef", "fish", "shrimp", "prawn", "tuna", "bean", "edamame"
];

const DAIRY_KEYWORDS = [
  "paneer", "yogurt", "curd", "milk", "cheese", "feta", "butter", "ghee", "cream"
];

const GRAIN_KEYWORDS = [
  "rice", "quinoa", "pasta", "bread", "tortilla", "roti", "oat", "couscous",
  "noodle", "besan", "flour"
];

export function getDepartment(name: string): GroceryDepartment {
  const lower = name.toLowerCase();
  if (PRODUCE_KEYWORDS.some((k) => lower.includes(k))) return "produce";
  if (DAIRY_KEYWORDS.some((k) => lower.includes(k))) return "dairy";
  if (PROTEIN_KEYWORDS.some((k) => lower.includes(k))) return "protein";
  if (GRAIN_KEYWORDS.some((k) => lower.includes(k))) return "grains";
  return "pantry";
}

export const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function buildWeeklyGroceryPlan(recipes: Recipe[], pantryItems: string[]): WeeklyGrocerySummary {
  const pantryNormalized = new Set(pantryItems.map((p) => p.trim().toLowerCase()));
  const itemMap = new Map<string, ConsolidatedItem>();

  recipes.forEach((recipe, idx) => {
    const dayName = DAY_NAMES[idx] ?? `Day ${idx + 1}`;
    for (const ing of recipe.ingredients) {
      const key = `${ing.name.toLowerCase()}_${ing.unit}`;
      const inPantry = pantryNormalized.has(ing.name.toLowerCase()) || ing.pantry_staple;
      const existing = itemMap.get(key);

      if (existing) {
        existing.totalQuantity += ing.quantity;
        if (!existing.daysUsed.some((d) => d.dayIndex === idx)) {
          existing.daysUsed.push({ dayIndex: idx, dayName, recipeName: recipe.name });
        }
      } else {
        itemMap.set(key, {
          id: key,
          name: ing.name,
          totalQuantity: ing.quantity,
          unit: ing.unit,
          pantryStaple: ing.pantry_staple,
          inPantry,
          department: getDepartment(ing.name),
          daysUsed: [{ dayIndex: idx, dayName, recipeName: recipe.name }],
        });
      }
    }
  });

  const allItems = Array.from(itemMap.values());
  const stockedPantryCount = allItems.filter((i) => i.inPantry).length;
  const toBuyCount = allItems.length - stockedPantryCount;
  const pantryEfficiencyPct = allItems.length > 0 ? Math.round((stockedPantryCount / allItems.length) * 100) : 0;

  const departmentMeta: { id: GroceryDepartment; title: string; emoji: string }[] = [
    { id: "produce", title: "Fresh Produce", emoji: "🥦" },
    { id: "protein", title: "Proteins & Legumes", emoji: "🍗" },
    { id: "dairy", title: "Dairy & Cold", emoji: "🧀" },
    { id: "grains", title: "Grains & Bakery", emoji: "🌾" },
    { id: "pantry", title: "Pantry & Seasonings", emoji: "🧂" },
  ];

  const departments: DepartmentGroup[] = departmentMeta
    .map((dept) => ({
      ...dept,
      items: allItems.filter((i) => i.department === dept.id).sort((a, b) => Number(a.inPantry) - Number(b.inPantry)),
    }))
    .filter((dept) => dept.items.length > 0);

  return {
    totalItemsCount: allItems.length,
    stockedPantryCount,
    toBuyCount,
    pantryEfficiencyPct,
    departments,
  };
}
