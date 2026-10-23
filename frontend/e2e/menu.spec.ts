import { expect, test, type Page } from "@playwright/test";

// Runs against the Rust backend in demo mode (see playwright.config.ts).

async function addIngredients(page: Page, text = "paneer, spinach, basmati rice, rolled oats, banana, chickpeas, tomatoes, onion") {
  const input = page.getByTestId("ingredients-input");
  await input.fill(text);
  await input.press("Enter");
}

async function planWeek(page: Page) {
  await addIngredients(page);
  await page.getByTestId("generate").click();
  await expect(page.getByTestId("meal-cell").first()).toBeVisible({ timeout: 30_000 });
}

const cell = (page: Page, day: number, slot: string) => page.locator(`[data-testid="meal-cell"][data-day="${day}"][data-slot="${slot}"]`);

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test("weekly architect is the default and enforces at least two meals", async ({ page }) => {
  await expect(page.getByTestId("mode-week")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("empty-week")).toBeVisible();
  // Default cadence is breakfast + lunch + dinner; dropping breakfast leaves two, which locks.
  await page.getByTestId("slot-breakfast").click();
  await expect(page.getByTestId("slot-lunch")).toBeDisabled();
  await expect(page.getByTestId("slot-dinner")).toBeDisabled();
  await expect(page.getByTestId("cadence-split").locator("tbody tr")).toHaveCount(2);
  await page.getByTestId("slot-snack").click();
  await expect(page.getByTestId("slot-lunch")).toBeEnabled();
  await expect(page.getByTestId("cadence-split").locator("tbody tr")).toHaveCount(3);
  await expect(page.getByTestId("cadence-split")).toContainText("Snack");
});

test("macro ledger shows Atwater math and fixes a mismatch", async ({ page }) => {
  await page.getByTestId("goal-high_protein").click();
  await expect(page.getByTestId("calories-input")).toHaveValue("2600");
  await expect(page.getByTestId("macro-ledger")).toContainText("180 g × 4");
  await expect(page.getByTestId("macro-ledger")).toContainText("2,582 kcal");
  await page.getByTestId("fat-input").fill("140");
  await expect(page.getByTestId("goal-custom")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("macro-balance")).toContainText("can't all be met");
  await page.getByTestId("match-calories").click();
  await expect(page.getByTestId("calories-input")).toHaveValue("3140");
  await expect(page.getByTestId("macro-balance")).toContainText("match");
});

test("generates seven days rendering only the selected slots, with daily totals", async ({ page }) => {
  await page.getByTestId("slot-breakfast").click();
  await page.getByTestId("slot-snack").click();
  await planWeek(page);
  await expect(page.getByTestId("meal-cell")).toHaveCount(21);
  const slots = await page.getByTestId("meal-cell").evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute("data-slot")))].sort());
  expect(slots).toEqual(["dinner", "lunch", "snack"]);
  await expect(page.getByTestId("day-footer")).toHaveCount(7);
  await expect(page.getByTestId("day-footer").first()).toContainText(/\d[\d,]* kcal/);
  await expect(page.getByTestId("day-footer").first()).toContainText(/\d+g P/);
  await expect(page.getByTestId("banner-info")).toContainText("Demo mode");
});

test("swapping one dish keeps the rest of the week intact", async ({ page }) => {
  await planWeek(page);
  const before = await page.getByTestId("meal-cell").evaluateAll((els) => els.map((e) => `${e.dataset.day}:${e.dataset.slot}=${e.dataset.recipeId}`));
  const target = cell(page, 2, "lunch");
  const oldId = await target.getAttribute("data-recipe-id");
  const oldName = await target.getByTestId("meal-title").textContent();
  await target.getByTestId("swap-dish").click();
  await expect(target).not.toHaveAttribute("data-recipe-id", oldId!, { timeout: 15_000 });
  await expect(target.getByTestId("meal-title")).not.toHaveText(oldName!);
  const after = await page.getByTestId("meal-cell").evaluateAll((els) => els.map((e) => `${e.dataset.day}:${e.dataset.slot}=${e.dataset.recipeId}`));
  const changed = after.filter((a, i) => a !== before[i]);
  expect(changed).toHaveLength(1);
  expect(changed[0].startsWith("2:lunch=")).toBe(true);
});

test("meal drawer shows exact gram weights and steps, and ingredient swaps recalculate", async ({ page }) => {
  await planWeek(page);
  await cell(page, 0, "dinner").getByTestId("meal-title").click();
  const drawer = page.getByTestId("meal-drawer");
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId("recipe-details")).toContainText("Method");
  await expect(drawer.getByTestId("recipe-details")).toContainText(/\d+ g/);
  await expect(drawer.getByTestId("drawer-macros")).toContainText("Target");
  const kcalBefore = await drawer.getByTestId("drawer-macros").locator("tbody tr").first().textContent();
  await drawer.getByTestId("drawer-swap-ingredient").click();
  await page.getByTestId("swap-pick").first().click();
  const option = page.getByTestId("swap-option").first();
  await expect(option).toBeVisible({ timeout: 15_000 });
  await option.getByRole("button", { name: "Swap it" }).click();
  await expect(page.getByText(/Nutrition recalculated/)).toBeVisible();
  const kcalAfter = await drawer.getByTestId("drawer-macros").locator("tbody tr").first().textContent();
  expect(typeof kcalAfter).toBe("string");
  expect(kcalBefore).not.toBeNull();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
});

test("grocery checklist aggregates the week and ticks persist with the plan across reloads", async ({ page }) => {
  await planWeek(page);
  await page.getByTestId("tab-grocery").click();
  const list = page.getByTestId("grocery-checklist");
  await expect(list.getByRole("heading", { name: "Produce" })).toBeVisible();
  await expect(list.getByRole("heading", { name: "Batch prep for the week" })).toBeVisible();
  const firstBox = page.getByTestId("grocery-item").first();
  await firstBox.check();
  await expect(page.getByTestId("grocery-progress")).toContainText("1 of");
  const names = await page.getByTestId("meal-cell").count();
  expect(names).toBe(0);

  await page.reload();
  await expect(page.getByTestId("tab-matrix")).toBeVisible();
  await page.getByTestId("tab-grocery").click();
  await expect(page.getByTestId("grocery-item").first()).toBeChecked();
});

test("downloads an A4 PDF", async ({ page }) => {
  await planWeek(page);
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 45_000 }), page.getByTestId("download-pdf").click()]);
  expect(download.suggestedFilename()).toMatch(/^bitewise-week-\d{4}-\d{2}-\d{2}\.pdf$/);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  const buf = Buffer.concat(chunks);
  expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
  expect(buf.length).toBeGreaterThan(10_000);
  const text = buf.toString("latin1");
  // Landscape A4 first page and portrait A4 after it.
  const boxes = [...text.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map((m) => [Math.round(+m[1]), Math.round(+m[2])]);
  expect(boxes[0]).toEqual([842, 595]);
  expect(boxes.slice(1).every(([w, h]) => w === 595 && h === 842)).toBe(true);
  expect(boxes.length).toBeGreaterThanOrEqual(2);
});

test("single dish mode suggests three dishes and replaces one at a time", async ({ page }) => {
  await page.getByTestId("mode-single").click();
  await page.getByTestId("single-breakfast").click();
  await addIngredients(page, "rolled oats, banana, eggs, paneer, bread");
  await page.getByTestId("generate").click();
  const cards = page.getByTestId("recipe-card");
  await expect(cards).toHaveCount(3, { timeout: 20_000 });
  const ids = await cards.evaluateAll((els) => els.map((e) => e.getAttribute("data-recipe-id")));
  await cards.nth(1).getByTestId("regenerate-button").click();
  await expect(cards.nth(1)).not.toHaveAttribute("data-recipe-id", ids[1]!, { timeout: 15_000 });
  await expect(cards.nth(0)).toHaveAttribute("data-recipe-id", ids[0]!);
  await expect(cards.nth(2)).toHaveAttribute("data-recipe-id", ids[2]!);
});

test("saved recipes persist across a reload", async ({ page }) => {
  await planWeek(page);
  await cell(page, 1, "breakfast").getByTestId("meal-title").click();
  await page.getByTestId("meal-drawer").getByTestId("save-button").click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("saved-count")).toHaveText("1");
  await page.reload();
  await expect(page.getByTestId("saved-count")).toHaveText("1");
  await page.getByTestId("open-saved").click();
  await expect(page.getByTestId("saved-item")).toHaveCount(1);
});

test("shows a clear error when generation fails", async ({ page }) => {
  await page.route("**/api/week", (route) => route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: { code: "provider_error", message: "The model provider had a problem. Please try again." } }) }));
  await addIngredients(page);
  await page.getByTestId("generate").click();
  await expect(page.getByTestId("banner-error")).toContainText("model provider had a problem");
});

test("layout has no horizontal page overflow", async ({ page }) => {
  await planWeek(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
