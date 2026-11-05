import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, fromServerSaved, importBatches, IMPORT_CHUNK_BYTES, MAX_SAVED, plansPath } from "../api";
import { movedToast, planDate } from "../format";
import { claimSavedImport, clearSaved, IMPORT_LOCK_MS, loadSaved, releaseSavedImport, saveRecipe, STORAGE_KEYS, withSaved, withUpdated, withoutSaved } from "../storage";
import type { Recipe } from "../types";

// My plans and saved dishes in the account (docs/freemium.md §9).

const recipe = (id: string, extra: Partial<Recipe> = {}) => ({ id, name: `Dish ${id}`, ingredients: [], steps: [], ...extra }) as unknown as Recipe;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

const call = (i = 0) => {
  const [url, init] = fetchMock.mock.calls[i] as [string, RequestInit | undefined];
  return { url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined };
};

describe("plans client", () => {
  it("lists a page with limit and the cursor", async () => {
    const page = { items: [{ id: "p2", created_at: "2026-11-03T05:00:00Z", updated_at: "2026-11-03T05:00:00Z", meal_slots: ["lunch"], days: 7, preview: ["A"], request: null }], next_before: "c1" };
    fetchMock.mockResolvedValueOnce(json(page)).mockResolvedValueOnce(json({ items: [], next_before: null }));
    expect(await api.listPlans()).toEqual(page);
    expect(call(0)).toMatchObject({ url: "/api/plans?limit=20", method: "GET" });
    await api.listPlans("c1");
    expect(call(1).url).toBe("/api/plans?limit=20&before=c1");
    expect(plansPath("a b&c", 5)).toBe("/api/plans?limit=5&before=a+b%26c");
  });

  it("deletes with a POST and surfaces 404 as an ApiError", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await api.deletePlan("wk_1");
    expect(call(0)).toMatchObject({ url: "/api/plans/wk_1/delete", method: "POST", body: {} });
    fetchMock.mockResolvedValueOnce(json({ error: { code: "not_found", message: "No such plan." } }, 404));
    await expect(api.deletePlan("nope")).rejects.toMatchObject({ status: 404, code: "not_found" });
  });
});

describe("saved dishes client", () => {
  it("maps the account list to the browser shape", async () => {
    fetchMock.mockResolvedValueOnce(json({ items: [{ recipe: recipe("r1"), saved_at: "2026-11-05T10:00:00Z" }] }));
    expect(await api.getSaved()).toEqual([{ recipe: recipe("r1"), savedAt: "2026-11-05T10:00:00Z" }]);
    expect(call(0)).toMatchObject({ url: "/api/saved", method: "GET" });
    expect(fromServerSaved({ recipe: recipe("x"), saved_at: "t" })).toEqual({ recipe: recipe("x"), savedAt: "t" });
  });

  it("guests get sign_in_required for the account list", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: { code: "sign_in_required", message: "Sign in", feature: "saved_sync" } }, 403));
    const e = await api.getSaved().catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ code: "sign_in_required", feature: "saved_sync" });
  });

  it("saves, unsaves and imports", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ recipe: recipe("r1", { name: "Server copy" }), saved_at: "2026-11-05T10:00:00Z" }, 201))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(json({ imported: 2, skipped: 1, items: [] }));
    expect(await api.saveRemote(recipe("r1"))).toEqual({ recipe: recipe("r1", { name: "Server copy" }), savedAt: "2026-11-05T10:00:00Z" });
    expect(call(0)).toMatchObject({ url: "/api/saved", method: "POST", body: { recipe: recipe("r1") } });
    await api.unsaveRemote("masala-dosa");
    expect(call(1)).toMatchObject({ url: "/api/saved/masala-dosa/delete", method: "POST" });
    expect(await api.importSaved([recipe("a"), recipe("b"), recipe("c")])).toMatchObject({ imported: 2, skipped: 1 });
    expect(call(2)).toMatchObject({ url: "/api/saved/import", method: "POST", body: { recipes: [recipe("a"), recipe("b"), recipe("c")] } });
  });

  it("splits large imports under the proxy body cap", async () => {
    const big = Array.from({ length: 5 }, (_, i) => recipe(`r${i}`, { description: "x".repeat(150 * 1024) } as Partial<Recipe>));
    const batches = importBatches(big);
    expect(batches.map((b) => b.length)).toEqual([2, 2, 1]);
    for (const b of batches) expect(JSON.stringify({ recipes: b }).length).toBeLessThan(IMPORT_CHUNK_BYTES + 1024);
    expect(importBatches(Array.from({ length: 250 }, (_, i) => recipe(`s${i}`))).flat()).toHaveLength(MAX_SAVED);
    expect(importBatches([])).toEqual([]);
    fetchMock.mockImplementation(async (_u: string, init: RequestInit) => json({ imported: JSON.parse(String(init.body)).recipes.length, skipped: 0, items: [] }));
    expect((await api.importSaved(big)).imported).toBe(5);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe("saved list edits", () => {
  it("pure edits leave localStorage alone", () => {
    const now = new Date("2026-11-05T10:00:00Z");
    const list = withSaved(withSaved([], recipe("a"), now), recipe("b"), now);
    expect(list.map((s) => s.recipe.id)).toEqual(["b", "a"]);
    expect(withSaved(list, recipe("a"), now).map((s) => s.recipe.id)).toEqual(["a", "b"]);
    expect(withUpdated(list, recipe("a", { name: "New" }))[1].recipe.name).toBe("New");
    expect(withoutSaved(list, "b").map((s) => s.recipe.id)).toEqual(["a"]);
    expect(localStorage.getItem(STORAGE_KEYS.SAVED_KEY)).toBeNull();
  });

  it("clears the browser list after a move", () => {
    saveRecipe([], recipe("a"));
    expect(loadSaved()).toHaveLength(1);
    clearSaved();
    expect(loadSaved()).toEqual([]);
  });

  it("lets one tab claim the import per account", () => {
    const t = 1_000_000;
    expect(claimSavedImport("u:a@b.c", t)).toBe(true);
    expect(claimSavedImport("u:a@b.c", t + 1000)).toBe(false);
    expect(claimSavedImport("u:other@b.c", t + 1000)).toBe(true);
    expect(claimSavedImport("u:other@b.c", t + IMPORT_LOCK_MS + 1001)).toBe(true);
    releaseSavedImport();
    expect(claimSavedImport("u:other@b.c", t + 2000)).toBe(true);
  });
});

describe("wording", () => {
  it("formats plan dates like Mon 3 Nov", () => {
    const now = new Date(2026, 10, 5, 12);
    expect(planDate(new Date(2026, 10, 3, 9).toISOString(), now)).toBe("Tue 3 Nov");
    expect(planDate(new Date(2026, 10, 2, 9).toISOString(), now)).toBe("Mon 2 Nov");
    expect(planDate(new Date(2025, 11, 29, 9).toISOString(), now)).toBe("Mon 29 Dec 2025");
    expect(planDate("garbage", now)).toBeNull();
  });

  it("counts moved dishes", () => {
    expect(movedToast(1)).toBe("Moved 1 saved dish to your account");
    expect(movedToast(3)).toBe("Moved 3 saved dishes to your account");
  });
});
