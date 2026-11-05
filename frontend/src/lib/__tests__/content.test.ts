import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "../storage";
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

describe("storage keys", () => {
  it("uses menugoblin.* keys", () => {
    expect(STORAGE_KEYS.SAVED_KEY).toBe("menugoblin.saved.v1");
    expect(STORAGE_KEYS.PREFS_KEY).toBe("menugoblin.preferences.v1");
    expect(Object.values(STORAGE_KEYS).every((k) => k.startsWith("menugoblin."))).toBe(true);
  });
});
