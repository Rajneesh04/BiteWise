// Display copy for /pricing. Mirrors docs/freemium.md §1. The source of truth for the actual
// limits is the backend (`backend/src/entitlements.rs`, served to the app by GET /api/me); if
// the two ever disagree the backend wins, so update this table whenever entitlements.rs changes.

export type Cell = { text: string; included: boolean };

export interface PlanRow {
  feature: string;
  note?: string;
  guest: Cell;
  member: Cell;
}

const yes = (text = "Included"): Cell => ({ text, included: true });
const no = (text = "Sign in to unlock"): Cell => ({ text, included: false });

export const PLAN_ROWS: PlanRow[] = [
  { feature: "Weekly meal plans", note: "A new seven-day plan", guest: yes("1 free week"), member: yes("4 weeks every 30 days") },
  { feature: "Swap a meal in your week", guest: yes("3 swaps"), member: yes("40 swaps every 30 days") },
  { feature: "Single-dish ideas", note: "Three options for one meal, plus “New dish”", guest: yes("3 a day"), member: yes("20 a day") },
  { feature: "Ingredient substitutes", note: "AI suggestions for swapping one ingredient", guest: yes("3 a day"), member: yes("20 a day") },
  { feature: "Meals per day", guest: yes("Up to 4"), member: yes("Up to 4") },
  { feature: "Your own calorie and macro targets", guest: yes(), member: yes() },
  { feature: "Cuisine choice and special requests", note: "“Rajma chawal on Sunday”", guest: yes(), member: yes() },
  { feature: "Calories and macros per meal and per day", note: "Including how the plan scores against your targets", guest: no(), member: yes() },
  { feature: "A4 PDF download, plan export and import", guest: no(), member: yes() },
];

/** Free for everyone, always: safety and the basics. */
export const ALWAYS_FREE = ["Diet type", "Allergies and foods to avoid", "Pantry ingredients", "Cooking time", "Servings", "Goal presets", "Grocery checklist"];

export const RESET_NOTE = "Daily limits reset at midnight India time. 30-day limits roll: each use counts for 30 days.";
