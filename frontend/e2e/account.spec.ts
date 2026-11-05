import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { addIngredients, axeViolations, cell, openStep, planWeek, signIn, startSetup, stubGoogle } from "./helpers";

// Guest limits, locks, sign-in and quotas (docs/freemium.md). Each test is a fresh guest.

test.beforeEach(async ({ page, context }) => {
  await stubGoogle(context);
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await startSetup(page);
});

const isPhone = (info: TestInfo) => info.project.name === "mobile";

/** Phones: select day `day` in the day chips (no-op on larger screens, where every day is shown). */
async function showDay(page: Page, day: number) {
  const chip = page.getByTestId(`day-chip-${day}`);
  if ((await chip.count()) === 0) return;
  await chip.click();
  await expect(chip).toHaveAttribute("aria-selected", "true");
}

/** The meal cell for `day` / `slot`, after bringing that day into view on phones. */
async function dayCell(page: Page, day: number, slot: string): Promise<Locator> {
  await showDay(page, day);
  return cell(page, day, slot);
}

/** Every meal's recipe id, day by day (walking the day chips on phones). */
async function weekRecipeIds(page: Page): Promise<(string | null)[]> {
  const read = () => page.getByTestId("meal-cell").evaluateAll((els) => els.map((e) => e.getAttribute("data-recipe-id")));
  const chips = await page.getByTestId(/^day-chip-\d$/).count();
  if (!chips) return read();
  const out: (string | null)[] = [];
  for (let i = 0; i < chips; i++) {
    await showDay(page, i);
    out.push(...(await read()));
  }
  return out;
}

/** A week toolbar button; on phones Import and Export sit in the "⋯" menu, opened first. */
async function weekAction(page: Page, id: string): Promise<Locator> {
  const more = page.getByTestId("more-actions");
  if ((await more.isVisible()) && id !== "download-pdf" && (await more.getAttribute("aria-expanded")) !== "true") await more.click();
  return page.getByTestId(id);
}

/** Resolves with the body of the next /api/events call whose name is `name`. */
const nextEvent = (page: Page, name: string) =>
  page.waitForRequest((r) => r.url().endsWith("/api/events") && r.method() === "POST" && r.postDataJSON()?.name === name).then((r) => r.postDataJSON());

test("a guest gets one free week, then the sign-in prompt", async ({ page }) => {
  await expect(page.getByTestId("usage-hint")).toHaveText("1 free week · no sign-in needed");
  await planWeek(page);
  await expect(page.getByTestId("usage-hint")).toContainText("sign in for more");
  const prompted = nextEvent(page, "sign_in_prompt_view");
  await (await weekAction(page, "new-week")).click();
  const prompt = page.getByTestId("sign-in-prompt");
  await expect(prompt).toBeVisible({ timeout: 15_000 });
  await expect(prompt.getByRole("heading")).toHaveText("You've used your free week");
  await expect(prompt).toContainText("current week");
  expect((await prompted).props.reason).toBe("week");
  await page.keyboard.press("Escape");
  // The first week is still there.
  expect(await weekRecipeIds(page)).toHaveLength(21);
});

test("guests see macro locks and the server sends no nutrition", async ({ page }, info) => {
  await addIngredients(page);
  const [res] = await Promise.all([page.waitForResponse("**/api/week/stream"), page.getByTestId("generate").click()]);
  await expect(page.getByTestId("meal-cell").first()).toBeVisible({ timeout: 30_000 });
  const result = (await res.text())
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .find((e) => e.type === "result");
  expect(result.plan.locked).toContain("macros");
  expect(result.plan.source).toBeUndefined();
  for (const d of result.plan.days) for (const m of d.meals) expect([m.recipe.nutrition, m.recipe.target_check]).toEqual([null, null]);

  await expect(page.getByTestId("meal-macros")).toHaveCount(0);
  await expect(page.getByTestId("day-footer")).toHaveCount(0);
  await expect(page.getByTestId("lock-day-totals").first()).toContainText("Sign in to see how each day hits your targets");
  await expect(page.getByTestId("week-summary-locked")).toBeVisible();
  if (isPhone(info)) {
    // Day view: no bars, no numbers on the chips, cards or in the week average.
    await expect(page.getByTestId("day-bars")).toHaveCount(0);
    await expect(page.getByTestId("day-verdict")).toHaveCount(0);
    await expect(page.getByTestId("day-chip-0")).toHaveText("Mon");
    await expect(page.getByTestId("meal-cell").first()).not.toContainText("kcal");
    await expect(page.getByTestId("week-average")).not.toContainText("kcal");
    expect(await axeViolations(page)).toEqual([]);
  } else {
    await expect(page.getByTestId("lock-macros")).toHaveCount(21);
  }
  await (await dayCell(page, 0, "dinner")).getByTestId("meal-title").click();
  await expect(page.getByTestId("drawer-macros-locked")).toBeVisible();
  await expect(page.getByTestId("drawer-macros")).toHaveCount(0);
  await expect(page.getByTestId("drawer-target")).toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);
});

test("locked controls open the sign-in prompt instead of acting", async ({ page }, info) => {
  await planWeek(page);
  const prompt = page.getByTestId("sign-in-prompt");
  for (const [id, heading] of [
    ["download-pdf", "Sign in to download the PDF"],
    ["export-plan", "Sign in to export your plan"],
    ["import-plan", "Sign in to import a plan"],
  ] as const) {
    const control = await weekAction(page, id);
    await expect(control).toHaveAttribute("data-locked", "true");
    const prompted = nextEvent(page, "sign_in_prompt_view");
    await control.click();
    await expect(prompt.getByRole("heading")).toHaveText(heading);
    expect((await prompted).props.reason).toBe(id === "download-pdf" ? "pdf" : id === "export-plan" ? "export" : "import");
    await expect(prompt.getByTestId("gis-stub")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(prompt).toBeHidden();
  }
  await page.getByTestId(isPhone(info) ? "lock-day-totals" : "lock-macros").first().click();
  await expect(prompt.getByRole("heading")).toHaveText("Sign in to see your macros");
});

test("customisation locks follow the features in /api/me", async ({ page }) => {
  // Default guests may customise; flip the flags as the backend config could.
  await page.route("**/api/me", async (route) => {
    const res = await route.fetch();
    const me = await res.json();
    me.features = { ...me.features, cuisines: false, special_requests: false, custom_targets: false, ingredient_swaps: false, max_slots: 3 };
    await route.fulfill({ response: res, json: me });
  });
  await page.reload();
  await startSetup(page);
  const prompt = page.getByTestId("sign-in-prompt");

  await openStep(page, "diet");
  await expect(page.getByTestId("cuisine-indian")).toHaveAttribute("data-locked", "true");
  await page.getByTestId("cuisine-indian").click();
  await expect(prompt.getByRole("heading")).toHaveText("Sign in to pick cuisine styles");
  await page.keyboard.press("Escape");

  await openStep(page, "request");
  await expect(page.getByTestId("request-input")).toHaveCount(0);
  await page.getByTestId("lock-special-requests").click();
  await expect(prompt.getByRole("heading")).toHaveText("Sign in to make special requests");
  await page.keyboard.press("Escape");

  // Exact macros (under More options) are read-only, with a lock that explains why.
  await openStep(page, "macros");
  await expect(page.getByTestId("macros-readonly")).toContainText("2,100");
  await expect(page.getByTestId("calories-input")).toHaveCount(0);
  await page.getByTestId("lock-custom-targets").click();
  await expect(prompt.getByRole("heading")).toHaveText("Sign in to set your own numbers");
  await page.keyboard.press("Escape");

  await openStep(page, "cadence");
  await page.getByTestId("slot-snack").click();
  await expect(prompt.getByRole("heading")).toHaveText("Sign in to plan more meals a day");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("slot-snack")).toHaveAttribute("aria-pressed", "false");

  // A locked wish is left out of the request entirely.
  await planWeek(page);
  await (await dayCell(page, 0, "lunch")).getByTestId("meal-title").click();
  await expect(page.getByTestId("swap-request-input")).toHaveCount(0);
  await page.getByTestId("drawer-swap-ingredient").click();
  await expect(prompt.getByRole("heading")).toHaveText("Sign in to swap ingredients");
});

test("signing in reveals the macros of the same week", async ({ page }, info) => {
  await planWeek(page);
  const ids = await weekRecipeIds(page);
  await expect(page.getByTestId("meal-macros")).toHaveCount(0);
  await signIn(page);
  await expect(page.getByTestId("meal-macros")).toHaveCount(isPhone(info) ? 3 : 21, { timeout: 15_000 });
  await expect(page.getByTestId("lock-macros")).toHaveCount(0);
  await expect(page.getByTestId("lock-day-totals")).toHaveCount(0);
  await expect(page.getByTestId(isPhone(info) ? "week-summary-line" : "week-summary")).toBeVisible();
  if (isPhone(info)) await expect(page.getByTestId("day-bars")).toBeVisible();
  expect(await weekRecipeIds(page)).toEqual(ids);
  // Swaps work on the week that moved into the account.
  const target = await dayCell(page, 3, "dinner");
  const oldId = await target.getAttribute("data-recipe-id");
  const [req] = await Promise.all([page.waitForRequest("**/api/week/meals/swap"), target.getByTestId("swap-dish").click()]);
  expect(req.postDataJSON()).toMatchObject({ plan_id: expect.any(String), day: 3, slot: "dinner" });
  await expect(target).not.toHaveAttribute("data-recipe-id", oldId!, { timeout: 15_000 });
  await expect(target.getByTestId("meal-macros")).toBeVisible();
});

test("a member's usage meter counts down", async ({ page }) => {
  await signIn(page);
  await page.getByTestId("account-button").click();
  const meter = page.getByTestId("quota-week");
  await expect(meter).toHaveAttribute("data-remaining", "4");
  await expect(meter).toContainText("4 of 4 weeks left this month");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("usage-hint")).toHaveText("4 of 4 weeks left this month");
  await startSetup(page);
  await planWeek(page);
  await expect(page.getByTestId("meal-macros").first()).toBeVisible();
  await page.getByTestId("account-button").click();
  await expect(meter).toHaveAttribute("data-remaining", "3");
  await expect(page.getByTestId("usage-hint")).toHaveText("3 of 4 weeks left this month");
});

test("a member over quota sees the reset date and the pay-interest question", async ({ page }) => {
  await signIn(page);
  await page.route("**/api/week/stream", (route) =>
    route.fulfill({
      status: 429,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "quota_exceeded",
          message: "You've planned 4 weeks in the last 30 days. More on 2 Dec.",
          quota: { kind: "week", limit: 4, used: 4, window: "30d", resets_at: "2026-12-02T04:00:00Z" },
        },
      }),
    }),
  );
  await startSetup(page);
  await addIngredients(page);
  const paywall = nextEvent(page, "paywall_view");
  await page.getByTestId("generate").click();
  const dialog = page.getByTestId("quota-dialog");
  await expect(dialog).toBeVisible();
  expect((await paywall).props.kind).toBe("week");
  await expect(dialog.getByTestId("quota-reset")).toContainText("2 Dec");
  await expect(dialog).toContainText("Would you pay ₹99 for 3 more weeks?");
  const interest = nextEvent(page, "pay_interest");
  await dialog.getByTestId("pay-yes").click();
  expect((await interest).props).toEqual({ answer: "yes", offer: "week" });
  await expect(dialog.getByTestId("pay-interest-thanks")).toBeVisible();
  await expect(page.getByTestId("banner-error")).toHaveCount(0);
});

test("signing out returns to guest", async ({ page }) => {
  await signIn(page);
  await page.getByTestId("account-button").click();
  await page.getByTestId("sign-out").click();
  await expect(page.getByTestId("account-button")).toBeHidden();
  await expect(page.getByTestId("google-button-header").getByTestId("gis-stub")).toBeVisible();
  const me = await (await page.request.get("/api/me")).json();
  expect(me.user).toBeNull();
  expect(me.tier).toBe("guest");
});

test("a rejected Google credential shows an error in the prompt", async ({ page }) => {
  await page.getByTestId("google-button-header").getByTestId("gis-stub").waitFor();
  const [res] = await Promise.all([page.waitForResponse("**/api/auth/google"), page.getByTestId("google-button-header").getByTestId("gis-stub").click()]);
  expect(res.status()).toBe(401);
  // The error is shown in the prompt; open it from a lock.
  await planWeek(page);
  await page.getByTestId("download-pdf").click();
  const prompt = page.getByTestId("sign-in-prompt");
  const [again] = await Promise.all([page.waitForResponse("**/api/auth/google"), prompt.getByTestId("gis-stub").click()]);
  expect(again.status()).toBe(401);
  await expect(prompt.getByTestId("sign-in-error")).toContainText("couldn't sign you in");
});

test("auth routes, the guest cookie and identity headers", async ({ page, context, request }) => {
  // Static /api/auth/* handlers win over the /api/[...path] proxy.
  const nonce = await request.get("/api/auth/nonce");
  expect(nonce.status()).toBe(200);
  const body = await nonce.json();
  expect(body.clientId).toBe("e2e.apps.googleusercontent.com");
  expect(body.nonce).toMatch(/^[A-Za-z0-9_-]{20,}$/);
  expect(nonce.headers()["set-cookie"]).toMatch(/mg_nonce=.*HttpOnly.*SameSite=Lax/i);
  expect((await request.post("/api/auth/google", { data: { credential: "bogus" } })).status()).toBe(401);
  expect((await request.post("/api/auth/dev", { headers: { "content-type": "text/plain" }, data: "x" })).status()).toBe(415);
  expect((await request.post("/api/auth/logout", { data: {} })).status()).toBe(204);
  // The backend-only session endpoint is not reachable through the proxy.
  expect((await request.post("/api/auth/session", { data: {} })).status()).toBe(404);
  // POSTs through the proxy must be JSON.
  expect((await request.post("/api/events", { headers: { "content-type": "text/plain" }, data: "x" })).status()).toBe(415);

  // The browser got an HttpOnly guest cookie (set by the first /api call, GET /api/me).
  await expect(page.getByTestId("usage-hint")).toBeVisible();
  const guest = (await context.cookies()).find((c) => c.name === "mg_guest");
  expect(guest?.value).toMatch(/^[0-9a-f-]{36}$/);
  expect(guest?.httpOnly).toBe(true);
  expect(guest?.sameSite).toBe("Lax");

  // Identity headers sent by the browser are ignored: only a verified session makes a member.
  const fake = Buffer.from(JSON.stringify({ sub: "dev:admin@example.com", email: "admin@example.com", name: "Admin", picture: null })).toString("base64url");
  const spoofed = await page.request.get("/api/me", { headers: { "x-bitewise-user": fake, "x-bitewise-key": "guess" } });
  const me = await spoofed.json();
  expect(me.user).toBeNull();
  expect(me.tier).toBe("guest");
  // A forged session cookie is ignored too.
  await context.addCookies([{ name: "mg_session", value: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.forged", url: page.url() }]);
  expect((await (await page.request.get("/api/me")).json()).user).toBeNull();
});
