import type { Recipe, TargetStatus, Unit } from "./types";

const FRACTIONS: [number, string][] = [
  [0.25, "¼"],
  [0.5, "½"],
  [0.75, "¾"],
];

export function formatQuantity(q: number, unit: Unit): string {
  if (unit === "g" || unit === "ml") return `${Math.round(q * 10) / 10} ${unit}`;
  const whole = Math.floor(q);
  const frac = q - whole;
  const f = FRACTIONS.find(([v]) => Math.abs(v - frac) < 0.01)?.[1];
  const num = f ? `${whole > 0 ? whole : ""}${f}` : `${Math.round(q * 100) / 100}`;
  const label = unit === "piece" ? "" : ` ${unit}`;
  return `${num}${label}`;
}

const PIECE_NAMES: Record<string, string> = { garlic: "garlic cloves", lemon: "lemon", "spring onion": "spring onions" };

export function ingredientLine(i: { name: string; quantity: number; unit: Unit }): string {
  const name = i.unit === "piece" ? (PIECE_NAMES[i.name] ?? i.name) : i.name;
  return `${formatQuantity(i.quantity, i.unit)} ${name}`.trim();
}

export const TARGET_LABEL: Record<TargetStatus, { label: string; tone: "good" | "ok" | "warn" | "muted" }> = {
  on_target: { label: "On target", tone: "good" },
  near_target: { label: "Near target", tone: "ok" },
  off_target: { label: "Off target", tone: "warn" },
  infeasible: { label: "Targets conflict", tone: "warn" },
  unverifiable: { label: "Can't verify", tone: "muted" },
};

export function totalMinutes(r: Recipe): number {
  return r.prep_minutes + r.cook_minutes;
}

export function shoppingList(r: Recipe): string[] {
  return r.ingredients.filter((i) => i.needs_shopping).map((i) => i.name);
}
