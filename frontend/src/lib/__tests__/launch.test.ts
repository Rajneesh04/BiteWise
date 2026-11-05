import { describe, expect, it } from "vitest";
import { readWeekStream, ApiError } from "../api";
import { parsePlan, serializePlan, planFileName } from "../planFile";
import { backendBase, clientIp, forwardedSearch, matchRoute } from "../server/proxy";
import { DEFAULT_PREFERENCES } from "../preferences";
import { DEFAULT_STUDIO } from "../studio";
import type { WeekPlan, WeekProgress } from "../types";

const plan = {
  id: "p1",
  meal_slots: ["lunch", "dinner"],
  slot_shares: [],
  daily_targets: { calories: 2000, protein_g: 100, carbs_g: 250, fat_g: 60, priority: "balance" },
  source: { mode: "demo", provider: "demo", model: "x" },
  warnings: [],
  days: [
    {
      index: 0,
      name: "Monday",
      meals: [
        {
          slot: "lunch",
          share: 0.5,
          targets: { calories: 1000, protein_g: 50, carbs_g: 125, fat_g: 30, priority: "balance" },
          repeat: false,
          recipe: { id: "r1", name: "Paneer Bhurji", ingredients: [], steps: [], nutrition: { per_serving: { calories: 1, protein_g: 1, carbs_g: 1, fat_g: 1 } } },
        },
      ],
    },
  ],
} as unknown as WeekPlan;

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      c.close();
    },
  });
}

describe("week stream reader", () => {
  it("reports progress and returns the plan, across chunk boundaries", async () => {
    const seen: WeekProgress[] = [];
    const lines = [
      JSON.stringify({ type: "progress", stage: "planning", attempt: 1 }),
      JSON.stringify({ type: "ping" }),
      JSON.stringify({ type: "progress", stage: "writing", done: 3, total: 21 }),
      JSON.stringify({ type: "result", plan }),
    ].join("\n") + "\n";
    const mid = Math.floor(lines.length / 2);
    const got = await readWeekStream(streamOf([lines.slice(0, mid), lines.slice(mid)]), (p) => seen.push(p));
    expect(got.id).toBe("p1");
    expect(seen).toEqual([{ stage: "planning", attempt: 1 }, { stage: "writing", done: 3, total: 21 }]);
  });

  it("throws the error event as an ApiError", async () => {
    const line = JSON.stringify({ type: "error", status: 504, error: { code: "week_timeout", message: "Too slow" } });
    await expect(readWeekStream(streamOf([line + "\n"]))).rejects.toMatchObject({ status: 504, code: "week_timeout", message: "Too slow" });
  });

  it("treats a stream that ends without a result as dropped", async () => {
    const err = await readWeekStream(streamOf([JSON.stringify({ type: "progress", stage: "checking" }) + "\n"])).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("stream_dropped");
  });
});

describe("plan files", () => {
  const week = { plan, prefs: DEFAULT_PREFERENCES, studio: DEFAULT_STUDIO, savedAt: "2026-10-24T10:00:00.000Z" };

  it("round-trips", () => {
    const r = parsePlan(serializePlan(week));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.week.plan.days[0].meals[0].recipe.name).toBe("Paneer Bhurji");
    expect(planFileName(week)).toBe("menugoblin-week-2026-10-24.json");
  });

  it("rejects other files with a reason", () => {
    expect(parsePlan("not json")).toEqual({ ok: false, message: "That file isn't valid JSON." });
    expect(parsePlan(JSON.stringify({ hello: 1 })).ok).toBe(false);
    expect(parsePlan(JSON.stringify({ format: "menugoblin.week", version: 99, week })).ok).toBe(false);
    expect(parsePlan(JSON.stringify({ format: "menugoblin.week", version: 1, week: { ...week, plan: { id: "x" } } })).ok).toBe(false);
  });
});

describe("api proxy rules", () => {
  it("allows only known routes and methods", () => {
    expect(matchRoute("GET", ["health"])).toBe("cheap");
    expect(matchRoute("POST", ["week", "stream"])).toBe("week");
    expect(matchRoute("POST", ["menu"])).toBe("ai");
    expect(matchRoute("POST", ["recipes", "abc-123", "regenerate"])).toBe("ai");
    expect(matchRoute("POST", ["recipes", "abc-123", "swap"])).toBe("cheap");
    expect(matchRoute("GET", ["me"])).toBe("cheap");
    expect(matchRoute("GET", ["plans", "latest"])).toBe("cheap");
    expect(matchRoute("GET", ["plans", "wk_abc-123"])).toBe("cheap");
    expect(matchRoute("POST", ["events"])).toBe("cheap");
    expect(matchRoute("POST", ["feedback"])).toBe("cheap");
    expect(matchRoute("GET", ["admin", "summary"])).toBe("cheap");
    expect(matchRoute("GET", ["admin", "feedback"])).toBe("cheap");
    expect(matchRoute("POST", ["week", "meals", "swap"])).toBe("ai");
    expect(matchRoute("POST", ["recipes", "abc-123", "substitutions"])).toBe("ai");
    // My plans and saved dishes (docs/freemium.md §9).
    expect(matchRoute("GET", ["plans"])).toBe("cheap");
    expect(matchRoute("POST", ["plans", "wk_abc-123", "delete"])).toBe("cheap");
    expect(matchRoute("GET", ["saved"])).toBe("cheap");
    expect(matchRoute("POST", ["saved"])).toBe("cheap");
    expect(matchRoute("POST", ["saved", "import"])).toBe("cheap");
    expect(matchRoute("POST", ["saved", "masala-dosa", "delete"])).toBe("cheap");
    // The non-streaming week endpoint and the backend-only session endpoint are not reachable.
    expect(matchRoute("POST", ["week"])).toBeNull();
    expect(matchRoute("POST", ["auth", "session"])).toBeNull();
    expect(matchRoute("GET", ["admin", "users"])).toBeNull();
    expect(matchRoute("POST", ["me"])).toBeNull();
    expect(matchRoute("GET", ["plans", "a", "b"])).toBeNull();
    expect(matchRoute("POST", ["plans"])).toBeNull();
    expect(matchRoute("GET", ["plans", "p1", "delete"])).toBeNull();
    expect(matchRoute("POST", ["plans", "latest", "delete", "x"])).toBeNull();
    expect(matchRoute("POST", ["plans", "..", "delete"])).toBeNull();
    expect(matchRoute("POST", ["plans", "a b", "delete"])).toBeNull();
    expect(matchRoute("GET", ["saved", "import"])).toBeNull();
    expect(matchRoute("GET", ["saved", "r1"])).toBeNull();
    expect(matchRoute("POST", ["saved", "r1"])).toBeNull();
    expect(matchRoute("GET", ["saved", "r1", "delete"])).toBeNull();
    expect(matchRoute("POST", ["saved", "r1", "delete", "x"])).toBeNull();
    expect(matchRoute("POST", ["saved", "import", "x"])).toBeNull();
    expect(matchRoute("POST", ["saved", "x".repeat(128), "delete"])).toBe("cheap");
    expect(matchRoute("POST", ["saved", "x".repeat(129), "delete"])).toBeNull();
    expect(matchRoute("POST", ["plans", "x".repeat(81), "delete"])).toBeNull();
    expect(matchRoute("GET", ["events"])).toBeNull();
    expect(matchRoute("GET", ["week"])).toBeNull();
    expect(matchRoute("POST", ["metrics"])).toBeNull();
    expect(matchRoute("POST", ["recipes", "..", "swap"])).toBeNull();
    expect(matchRoute("POST", ["recipes", "a/b", "swap"])).toBeNull();
  });

  it("forwards short query strings only", () => {
    expect(forwardedSearch("http://x/api/admin/summary?days=7")).toBe("?days=7");
    expect(forwardedSearch("http://x/api/plans?limit=20&before=abc")).toBe("?limit=20&before=abc");
    expect(forwardedSearch("http://x/api/me")).toBe("");
    expect(forwardedSearch(`http://x/api/me?${"a".repeat(600)}`)).toBe("");
  });

  it("normalizes the backend URL", () => {
    expect(backendBase(undefined)).toBe("http://127.0.0.1:8080");
    expect(backendBase("bitewise-backend:10000")).toBe("http://bitewise-backend:10000");
    expect(backendBase("https://api.example.com/")).toBe("https://api.example.com");
  });

  it("takes the client IP added by the trusted proxy, not client-supplied entries", () => {
    const h = (m: Record<string, string>) => (n: string) => m[n] ?? null;
    expect(clientIp(h({ "x-forwarded-for": "6.6.6.6, 203.0.113.9" }))).toBe("203.0.113.9");
    expect(clientIp(h({ "x-forwarded-for": "6.6.6.6, 203.0.113.9, 10.0.0.2" }), undefined, 2)).toBe("203.0.113.9");
    expect(clientIp(h({ "cf-connecting-ip": "198.51.100.4", "x-forwarded-for": "1.1.1.1" }), "CF-Connecting-IP")).toBe("198.51.100.4");
    expect(clientIp(h({}))).toBeNull();
  });
});

import { cleanRequest } from "../api";
import { generalPantry, MAX_INGREDIENTS } from "../preferences";
import { hydrateStudio as hydrate } from "../studio";

describe("special requests", () => {
  it("are trimmed, collapsed and dropped when empty", () => {
    expect(cleanRequest("  rajma\n chawal  ")).toBe("rajma chawal");
    expect(cleanRequest("   ")).toBeUndefined();
    expect(cleanRequest(undefined)).toBeUndefined();
    expect(cleanRequest("x".repeat(400))?.length).toBe(300);
  });
  it("are kept with the studio settings", () => {
    expect(hydrate({ request: "no paneer" }).request).toBe("no paneer");
    expect(hydrate({ request: 42 }).request).toBe("");
    expect(hydrate({ request: "y".repeat(500) }).request.length).toBe(300);
  });
});

describe("everyday pantry", () => {
  it("adds staples without duplicates and respects the diet", () => {
    const veg = generalPantry(["onion", "Paneer"], "vegetarian");
    expect(veg.filter((i) => i.toLowerCase() === "onion")).toHaveLength(1);
    expect(veg).toContain("toor dal");
    expect(veg).toContain("curd");
    expect(veg).not.toContain("eggs");
    expect(veg.filter((i) => i.toLowerCase() === "paneer")).toHaveLength(1);
    const vegan = generalPantry([], "vegan");
    expect(vegan.some((i) => ["curd", "milk", "paneer", "ghee", "eggs"].includes(i))).toBe(false);
    expect(generalPantry([], "eggetarian")).toContain("eggs");
  });
  it("skips excluded foods and stays under the limit", () => {
    expect(generalPantry([], "vegetarian", ["peanuts", "dairy"]).some((i) => ["peanuts", "curd", "paneer"].includes(i))).toBe(false);
    const full = generalPantry(Array.from({ length: 30 }, (_, i) => `item ${i}`), "no_preference");
    expect(full.length).toBe(MAX_INGREDIENTS);
  });
});
