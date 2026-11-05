import { hydratePreferences } from "./preferences";
import { hydrateStudio, isWeekPlan, type SavedWeek } from "./studio";

/** Plan files are JSON so they can be moved between browsers or devices. */
export const PLAN_FILE_FORMAT = "menugoblin.week";
export const PLAN_FILE_VERSION = 1;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

interface PlanFile {
  format: typeof PLAN_FILE_FORMAT;
  version: number;
  exportedAt: string;
  week: SavedWeek;
}

export function planFileName(week: SavedWeek): string {
  const day = (week.savedAt || new Date().toISOString()).slice(0, 10);
  return `menugoblin-week-${day}.json`;
}

export function serializePlan(week: SavedWeek, now = new Date()): string {
  const file: PlanFile = { format: PLAN_FILE_FORMAT, version: PLAN_FILE_VERSION, exportedAt: now.toISOString(), week };
  return JSON.stringify(file, null, 2);
}

export type ParseResult = { ok: true; week: SavedWeek } | { ok: false; message: string };

/** Validate an imported plan file. Unknown or damaged files are rejected with a readable reason. */
export function parsePlan(text: string): ParseResult {
  if (text.length > MAX_FILE_BYTES) return { ok: false, message: "That file is too large to be a MenuGoblin plan." };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, message: "That file isn't valid JSON." };
  }
  const f = data as Partial<PlanFile> | null;
  if (!f || f.format !== PLAN_FILE_FORMAT) return { ok: false, message: "That file isn't a MenuGoblin plan." };
  if (typeof f.version !== "number" || f.version > PLAN_FILE_VERSION) {
    return { ok: false, message: "That plan was saved by a newer version of MenuGoblin." };
  }
  const w = f.week as Partial<SavedWeek> | undefined;
  if (!w || !isWeekPlan(w.plan) || !w.prefs) return { ok: false, message: "That plan file is incomplete or damaged." };
  return {
    ok: true,
    week: {
      plan: w.plan,
      prefs: hydratePreferences(w.prefs),
      studio: hydrateStudio(w.studio),
      savedAt: typeof w.savedAt === "string" ? w.savedAt : new Date().toISOString(),
    },
  };
}

/** Trigger a browser download of `week` as a JSON file. */
export function downloadPlan(week: SavedWeek): void {
  const blob = new Blob([serializePlan(week)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = planFileName(week);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
