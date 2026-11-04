import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGACY_KEYS, STORAGE_KEYS, migrateLegacyKeys } from "../storage";
import { MAX_EVENT_BYTES, shapeEvent, track } from "../track";

describe("track payload shaping", () => {
  it("keeps string, finite number and boolean props only", () => {
    const p = shapeEvent("tab_view", { tab: "grocery", n: 3, ok: true, bad: NaN, inf: Infinity, obj: { a: 1 }, arr: [1], nil: null, undef: undefined }, "/");
    expect(p).toEqual({ name: "tab_view", path: "/", props: { tab: "grocery", n: 3, ok: true } });
  });

  it("omits props when none survive and omits an empty path", () => {
    expect(shapeEvent("page_view", { x: { y: 1 } }, "")).toEqual({ name: "page_view" });
    expect(shapeEvent("page_view")).toEqual({ name: "page_view" });
  });

  it("trims long strings and paths and caps the body at 1 KB", () => {
    const long = "x".repeat(5000);
    const p = shapeEvent("pay_interest", { answer: "yes", a: long, b: long, c: long, d: long, e: long, f: long }, `/${long}`);
    expect(p.path?.length).toBe(200);
    expect(p.props?.answer).toBe("yes");
    expect(String(p.props?.a).length).toBe(200);
    expect(new TextEncoder().encode(JSON.stringify(p)).length).toBeLessThanOrEqual(MAX_EVENT_BYTES);
    expect(Object.keys(p.props ?? {}).length).toBeLessThan(7);
  });
});

describe("track()", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("POSTs JSON to /api/events with keepalive and the current path", () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    track("grocery_open", { from: "tab" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/events");
    expect(init.method).toBe("POST");
    expect(init.keepalive).toBe(true);
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual({ name: "grocery_open", props: { from: "tab" }, path: window.location.pathname });
  });

  it("never throws when the request fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(() => track("feedback_open")).not.toThrow();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw new Error("boom");
      }),
    );
    expect(() => track("feedback_open")).not.toThrow();
    await Promise.resolve();
  });
});

describe("storage key migration", () => {
  beforeEach(() => localStorage.clear());

  it("uses bitewise.* keys", () => {
    expect(STORAGE_KEYS.SAVED_KEY).toBe("bitewise.saved.v1");
    expect(STORAGE_KEYS.PREFS_KEY).toBe("bitewise.preferences.v1");
    expect(Object.values(STORAGE_KEYS).every((k) => k.startsWith("bitewise."))).toBe(true);
  });

  it("copies old values when the new key is absent and removes the old keys", () => {
    localStorage.setItem("menugoblin.saved.v1", '[{"saved":1}]');
    localStorage.setItem("menugoblin.preferences.v1", '{"servings":2}');
    migrateLegacyKeys(localStorage);
    expect(localStorage.getItem("bitewise.saved.v1")).toBe('[{"saved":1}]');
    expect(localStorage.getItem("bitewise.preferences.v1")).toBe('{"servings":2}');
    expect(localStorage.getItem("menugoblin.saved.v1")).toBeNull();
    expect(localStorage.getItem("menugoblin.preferences.v1")).toBeNull();
  });

  it("never overwrites a newer value, but still removes the old key", () => {
    localStorage.setItem("menugoblin.preferences.v1", '{"servings":2}');
    localStorage.setItem("bitewise.preferences.v1", '{"servings":4}');
    migrateLegacyKeys(localStorage);
    expect(localStorage.getItem("bitewise.preferences.v1")).toBe('{"servings":4}');
    expect(localStorage.getItem("menugoblin.preferences.v1")).toBeNull();
  });

  it("is a no-op without old keys and keeps the old key if copying fails", () => {
    migrateLegacyKeys(localStorage);
    expect(localStorage.length).toBe(0);

    const data = new Map<string, string>([["menugoblin.saved.v1", "[]"]]);
    const failing = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: (k: string) => void data.delete(k),
    } as unknown as Storage;
    expect(() => migrateLegacyKeys(failing)).not.toThrow();
    expect(data.get("menugoblin.saved.v1")).toBe("[]");
  });

  it("runs automatically on first storage access", async () => {
    vi.resetModules();
    const recipe = { id: "r1", name: "Dal", ingredients: [], steps: [] };
    localStorage.setItem(LEGACY_KEYS[0][0], JSON.stringify([{ recipe, savedAt: "2026-11-01T00:00:00Z" }]));
    const fresh = await import("../storage");
    expect(fresh.loadSaved().map((s) => s.recipe.id)).toEqual(["r1"]);
    expect(localStorage.getItem("menugoblin.saved.v1")).toBeNull();
    expect(localStorage.getItem("bitewise.saved.v1")).not.toBeNull();
  });
});
