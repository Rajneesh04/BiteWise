import { expect, test, type Locator, type Page } from "@playwright/test";
import { axeViolations, cell, memberEmail, planWeek, signIn, startSetup, stubGoogle } from "./helpers";

// My plans and saved dishes in the account (docs/freemium.md §9). Each test starts as a fresh guest.

test.beforeEach(async ({ page, context }) => {
  await stubGoogle(context);
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await startSetup(page);
});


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

const SAVED_KEY = "menugoblin.saved.v1";
const localPlanId = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("menugoblin.week.v1") ?? "null")?.plan?.id ?? null);
const recipeIds = (page: Page) => weekRecipeIds(page);
/** Day-0 dish names in slot order, without repeats: what a PlanSummary preview shows. */
const dayZeroNames = async (page: Page) => {
  await showDay(page, 0);
  const names = await page.locator('[data-testid="meal-cell"][data-day="0"] [data-testid="meal-title"]').allTextContents();
  return [...new Set(names.map((n) => n.trim()))].slice(0, 3);
};

/** Clicks a week toolbar action, opening the phone toolbar's "⋯" menu first when it's there. */
async function weekAction(page: Page, id: string) {
  const more = page.getByTestId("more-actions");
  if (await more.isVisible()) await more.click();
  await page.getByTestId(id).click();
}

async function openMyPlans(page: Page) {
  await page.getByTestId("account-button").click();
  await page.getByTestId("open-plans").click();
  const panel = page.getByTestId("plans-drawer");
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("plans-loading")).toHaveCount(0);
  return panel;
}

test("a member's weeks are listed newest first, reopened and deleted", async ({ page }) => {
  await signIn(page);
  await startSetup(page);
  await planWeek(page);
  const firstId = await localPlanId(page);
  const firstIds = await recipeIds(page);
  const firstPreview = await dayZeroNames(page);
  expect(firstId).toBeTruthy();

  await weekAction(page, "new-week");
  await expect.poll(() => localPlanId(page), { timeout: 30_000 }).not.toBe(firstId);
  await expect(page.getByTestId("meal-cell").first()).toBeVisible();
  const secondId = await localPlanId(page);
  const secondPreview = await dayZeroNames(page);

  const opened = page.waitForRequest((r) => r.url().endsWith("/api/events") && r.postDataJSON()?.name === "plans_open");
  const panel = await openMyPlans(page);
  await opened;
  const rows = panel.getByTestId("plan-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAttribute("data-plan-id", secondId);
  await expect(rows.nth(1)).toHaveAttribute("data-plan-id", firstId!);
  await expect(rows.nth(0).getByTestId("plan-current")).toHaveText("Open now");
  await expect(rows.nth(1).getByTestId("plan-current")).toHaveCount(0);
  await expect(rows.nth(0).getByTestId("plan-date")).toHaveText(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} [A-Z][a-z]{2,3}$/);
  await expect(rows.nth(0).getByTestId("plan-slots")).toContainText("Breakfast + Lunch + Dinner");
  await expect(rows.nth(0).getByTestId("plan-preview").locator("li")).toHaveText(secondPreview);
  await expect(rows.nth(1).getByTestId("plan-preview").locator("li")).toHaveText(firstPreview);
  expect(await axeViolations(page)).toEqual([]);

  // Open the older week: it replaces the view and localStorage, and survives a reload.
  const reopened = page.waitForRequest((r) => r.url().endsWith("/api/events") && r.postDataJSON()?.name === "plan_reopen");
  await rows.nth(1).getByTestId("plan-open").click();
  await expect(panel).toBeHidden();
  await reopened;
  await expect(page.getByText(/^Opened your week from /)).toBeVisible();
  await expect(page.getByTestId("mode-week")).toHaveAttribute("aria-checked", "true");
  expect(await localPlanId(page)).toBe(firstId);
  expect(await recipeIds(page)).toEqual(firstIds);
  const latest = page.waitForResponse("**/api/plans/latest");
  await page.reload();
  await latest;
  await expect(page.getByTestId("meal-cell").first()).toBeVisible();
  await page.waitForTimeout(300);
  expect(await localPlanId(page)).toBe(firstId);
  expect(await recipeIds(page)).toEqual(firstIds);

  // Delete the newer one, after backing out of the first confirm.
  await openMyPlans(page);
  await expect(rows.nth(1).getByTestId("plan-current")).toHaveText("Open now");
  await rows.nth(0).getByTestId("plan-delete").click();
  await expect(rows.nth(0).getByTestId("plan-confirm")).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await rows.nth(0).getByTestId("plan-delete-cancel").click();
  await expect(rows).toHaveCount(2);
  await rows.nth(0).getByTestId("plan-delete").click();
  const deleted = page.waitForResponse((r) => r.url().endsWith(`/api/plans/${secondId}/delete`));
  await rows.nth(0).getByTestId("plan-delete-confirm").click();
  expect((await deleted).status()).toBe(204);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute("data-plan-id", firstId!);
  expect((await page.request.get(`/api/plans/${secondId}`)).status()).toBe(404);
  const list = await (await page.request.get("/api/plans")).json();
  expect(list.items.map((p: { id: string }) => p.id)).toEqual([firstId]);
  // The open week is still on screen.
  await page.keyboard.press("Escape");
  expect(await recipeIds(page)).toHaveLength(21);
});

test("a member with no weeks sees the empty state", async ({ page }) => {
  await signIn(page);
  const panel = await openMyPlans(page);
  await expect(panel.getByTestId("plans-empty")).toContainText("Your weeks will appear here");
  await expect(panel.getByTestId("plans-more")).toHaveCount(0);
});

test("guests tapping My plans get the sign-in prompt", async ({ page }) => {
  const prompted = page.waitForRequest((r) => r.url().endsWith("/api/events") && r.postDataJSON()?.name === "sign_in_prompt_view");
  await page.getByTestId("open-plans-guest").click();
  const prompt = page.getByTestId("sign-in-prompt");
  await expect(prompt.getByRole("heading")).toHaveText("Sign in to keep your weeks");
  await expect(prompt.getByTestId("sign-in-unlocks").locator("li").first()).toHaveText("Your past weeks and saved dishes, on every device");
  expect((await prompted).postDataJSON().props.reason).toBe("my_plans");
  await expect(page.getByTestId("plans-drawer")).toHaveCount(0);
  // Guests have no account list of saved dishes.
  expect((await page.request.get("/api/saved")).status()).toBe(403);
});

test("a guest's saved dish moves into the account on sign-in", async ({ page, browser }) => {
  await planWeek(page);
  const dish = await dayCell(page, 1, "lunch");
  const id = await dish.getAttribute("data-recipe-id");
  await dish.getByTestId("meal-title").click();
  await page.getByTestId("meal-drawer").getByTestId("save-button").click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("saved-count")).toHaveText("1");
  await page.getByTestId("open-saved").click();
  await expect(page.getByTestId("saved-source")).toHaveText("Saved in this browser · Sign in to keep them on every device");
  await page.keyboard.press("Escape");

  const email = memberEmail("saver");
  const imported = page.waitForRequest("**/api/saved/import");
  await signIn(page, email);
  const body = (await imported).postDataJSON();
  expect(body.recipes.map((r: { id: string }) => r.id)).toEqual([id]);
  await expect(page.getByText("Moved 1 saved dish to your account")).toBeVisible();
  expect(await page.evaluate((k) => localStorage.getItem(k), SAVED_KEY)).toBeNull();
  await expect(page.getByTestId("saved-count")).toHaveText("1");
  await page.getByTestId("open-saved").click();
  await expect(page.getByTestId("saved-source")).toHaveText("Saved to your account");
  await expect(page.getByTestId("saved-item")).toHaveCount(1);
  await expect(page.getByTestId("saved-item").first()).toHaveAttribute("data-recipe-id", id!);
  await page.keyboard.press("Escape");

  // A reload does not import again.
  let again = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/api/saved/import")) again += 1;
  });
  await page.reload();
  await expect(page.getByTestId("saved-count")).toHaveText("1");

  // Another browser with the same account sees it.
  const other = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  await stubGoogle(other);
  const p2 = await other.newPage();
  await p2.goto("/");
  await signIn(p2, email);
  await expect(p2.getByTestId("saved-count")).toHaveText("1");
  await p2.getByTestId("open-saved").click();
  await expect(p2.getByTestId("saved-item").first()).toHaveAttribute("data-recipe-id", id!);
  await other.close();
  expect(again).toBe(0);
});

test("a member's unsave sticks after a reload, and a failed save rolls back", async ({ page }) => {
  await signIn(page);
  await startSetup(page);
  await planWeek(page);
  await (await dayCell(page, 0, "dinner")).getByTestId("meal-title").click();
  const drawer = page.getByTestId("meal-drawer");
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/saved") && r.request().method() === "POST");
  await drawer.getByTestId("save-button").click();
  expect((await saved).status()).toBe(201);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("saved-count")).toHaveText("1");
  // Members' dishes are not kept in the browser.
  expect(await page.evaluate((k) => localStorage.getItem(k), SAVED_KEY)).toBeNull();

  await page.reload();
  await expect(page.getByTestId("saved-count")).toHaveText("1");
  await page.getByTestId("open-saved").click();
  const removed = page.waitForResponse((r) => /\/api\/saved\/[^/]+\/delete$/.test(r.url()));
  await page.getByTestId("saved-item").first().getByRole("button", { name: /^Remove / }).click();
  expect((await removed).status()).toBe(204);
  await expect(page.getByTestId("saved-item")).toHaveCount(0);
  await page.keyboard.press("Escape");
  const reloaded = page.waitForResponse((r) => r.url().endsWith("/api/saved") && r.request().method() === "GET");
  await page.reload();
  await reloaded;
  await expect(page.getByTestId("saved-count")).toHaveText("0");

  // The server refuses: the optimistic save is undone and the reason shown.
  await page.route("**/api/saved", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ error: { code: "invalid_input", message: "You can save up to 200 dishes. Remove some first." } }) })
      : route.continue(),
  );
  await (await dayCell(page, 0, "dinner")).getByTestId("meal-title").click();
  await drawer.getByTestId("save-button").click();
  await expect(page.getByText("You can save up to 200 dishes. Remove some first.")).toBeVisible();
  await expect(page.getByTestId("saved-count")).toHaveText("0");
});
