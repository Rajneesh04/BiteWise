import { expect, test, type Page } from "@playwright/test";

async function cookPaneerNight(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: /Paneer night/ }).click();
  await expect(page.getByTestId("ingredients-chip")).toHaveCount(5);
  await page.getByRole("button", { name: "Cook up my menu" }).click();
  await expect(page.getByTestId("recipe-card")).toHaveCount(3);
}

const cardNames = (page: Page) => page.getByTestId("recipe-name").allTextContents();

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
});

test("form requires an ingredient and supports add, edit and remove", async ({ page }) => {
  await page.goto("/");
  const cook = page.getByRole("button", { name: "Cook up my menu" });
  await expect(cook).toBeDisabled();
  const input = page.getByTestId("ingredients-input");
  await input.fill("tofu, broccoli");
  await input.press("Enter");
  await expect(page.getByTestId("ingredients-chip")).toHaveCount(2);
  await page.getByRole("button", { name: "Edit broccoli" }).click();
  await page.getByRole("textbox", { name: "Edit broccoli" }).fill("cauliflower");
  await page.getByRole("button", { name: "Save edit" }).click();
  await expect(page.getByTestId("ingredients-chip").nth(1)).toContainText("cauliflower");
  await page.getByRole("button", { name: "Remove tofu" }).click();
  await expect(page.getByTestId("ingredients-chip")).toHaveCount(1);
  await expect(cook).toBeEnabled();
  // Targets are displayed beside their controls.
  await page.getByLabel("Calories").fill("700");
  await expect(page.getByTestId("calories-value")).toHaveText("700 kcal");
});

test("generates a menu with demo labelling and estimated macros", async ({ page }) => {
  await cookPaneerNight(page);
  await expect(page.getByTestId("banner-info")).toContainText("Demo kitchen");
  await expect(page.getByTestId("macros").first()).toContainText("kcal");
  await expect(page.getByText("Per serving · estimated").first()).toBeVisible();
  await page.getByRole("button", { name: "View recipe" }).first().click();
  await expect(page.getByTestId("recipe-details").first()).toContainText("Method");
  await expect(page.getByTestId("recipe-details").first()).toContainText("Nutrition is an estimate");
});

test("regenerating one recipe keeps the other two", async ({ page }) => {
  await cookPaneerNight(page);
  const before = await cardNames(page);
  const ids = await page.getByTestId("recipe-card").evaluateAll((els) => els.map((e) => e.getAttribute("data-recipe-id")));
  await page.getByTestId("regenerate-button").nth(1).click();
  await expect(page.getByTestId("recipe-name").nth(1)).not.toHaveText(before[1]);
  const after = await cardNames(page);
  const afterIds = await page.getByTestId("recipe-card").evaluateAll((els) => els.map((e) => e.getAttribute("data-recipe-id")));
  expect(after[0]).toBe(before[0]);
  expect(after[2]).toBe(before[2]);
  expect(afterIds[0]).toBe(ids[0]);
  expect(afterIds[2]).toBe(ids[2]);
  expect(before).not.toContain(after[1]);
});

test("swapping an ingredient updates the recipe and recalculates nutrition", async ({ page }) => {
  await cookPaneerNight(page);
  const card = page.getByTestId("recipe-card").first();
  const kcalBefore = await card.getByTestId("macros").innerText();
  await card.getByRole("button", { name: "Swap" }).click();
  const dialog = page.getByRole("dialog");
  const first = dialog.getByTestId("swap-pick").first();
  const original = (await first.innerText()).trim();
  await first.click();
  await expect(dialog.getByTestId("swap-option").first()).toBeVisible();
  const optionText = await dialog.getByTestId("swap-option").first().innerText();
  await dialog.getByRole("button", { name: "Swap it" }).first().click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: "Nutrition recalculated" })).toBeVisible();
  await card.getByRole("button", { name: "View recipe" }).click();
  const details = card.getByTestId("recipe-details");
  const newName = optionText.split("\n")[0].replace(/^[\d.¼½¾]+\s*(g|ml|tsp|tbsp|cup|kg|l|pinch)?\s*/, "").trim();
  await expect(details).toContainText(newName);
  await expect(details).toContainText("Swapped");
  expect(original.length).toBeGreaterThan(0);
  expect(await card.getByTestId("macros").innerText()).not.toBe(kcalBefore);
});

test("saved recipes persist across a page refresh", async ({ page }) => {
  await cookPaneerNight(page);
  const name = (await cardNames(page))[0];
  await page.getByTestId("save-button").first().click();
  await expect(page.getByTestId("saved-count")).toHaveText("1");
  await page.reload();
  await expect(page.getByTestId("saved-count")).toHaveText("1");
  await page.getByTestId("open-saved").click();
  const drawer = page.getByTestId("saved-drawer");
  await expect(drawer.getByTestId("saved-item")).toHaveCount(1);
  await expect(drawer).toContainText(name);
  await drawer.getByRole("button", { name: `Remove ${name}` }).click();
  await expect(drawer).toContainText("Nothing saved yet");
  await page.reload();
  await expect(page.getByTestId("saved-count")).toHaveText("0");
});

test("edit preferences keeps entries; another menu brings new dishes", async ({ page }) => {
  await cookPaneerNight(page);
  const first = await cardNames(page);
  await page.getByRole("button", { name: "Generate another menu" }).click();
  await expect(page.getByTestId("recipe-card")).toHaveCount(3);
  const second = await cardNames(page);
  for (const n of second) expect(first).not.toContain(n);
  await page.getByRole("button", { name: "Edit preferences" }).click();
  await expect(page.getByTestId("ingredients-chip")).toHaveCount(5);
  await page.reload();
  await expect(page.getByTestId("ingredients-chip")).toHaveCount(5);
});

test("shows an error state when the backend fails", async ({ page }) => {
  await page.route("**/api/menu", (route) =>
    route.fulfill({ status: 504, contentType: "application/json", body: JSON.stringify({ error: { code: "provider_timeout", message: "The kitchen goblin took too long to answer. Please try again." } }) }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: /Pantry rescue/ }).click();
  await page.getByRole("button", { name: "Cook up my menu" }).click();
  await expect(page.getByTestId("banner-error")).toContainText("took too long");
  await expect(page.getByRole("button", { name: "Cook up my menu" })).toBeVisible();
});

test("layout has no horizontal overflow", async ({ page }) => {
  await page.goto("/");
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(await overflow()).toBeLessThanOrEqual(0);
  await cookPaneerNight(page);
  expect(await overflow()).toBeLessThanOrEqual(0);
});
