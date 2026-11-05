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

/** Ingredient name as written next to its quantity ("2 garlic cloves", not "2 garlic"). */
export function ingredientName(i: { name: string; unit: Unit }): string {
  return i.unit === "piece" ? (PIECE_NAMES[i.name] ?? i.name) : i.name;
}

export function ingredientLine(i: { name: string; quantity: number; unit: Unit }): string {
  return `${formatQuantity(i.quantity, i.unit)} ${ingredientName(i)}`.trim();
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

/**
 * A plan's date in My plans: "Mon 3 Nov", with the year when it isn't this year ("Mon 3 Nov 2025").
 * Local time; null for an unreadable timestamp.
 */
export function planDate(iso: string, now = new Date()): string | null {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  const part = (o: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-GB", o);
  const out = [part({ weekday: "short" }), part({ day: "numeric" }), part({ month: "short" })];
  if (d.getFullYear() !== now.getFullYear()) out.push(String(d.getFullYear()));
  return out.join(" ");
}

/** Toast after sign-in moved the browser's saved dishes: "Moved 3 saved dishes to your account". */
export const movedToast = (n: number) => `Moved ${n} saved ${n === 1 ? "dish" : "dishes"} to your account`;
