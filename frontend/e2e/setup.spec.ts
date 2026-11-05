import { expect, test, type Page } from "@playwright/test";
import { axeViolations, openStep, startSetup, stubGoogle } from "./helpers";

// Landing (D) and quick setup (E). Every test starts as a fresh guest.

test.beforeEach(async ({ page, context }) => {
  await stubGoogle(context);
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test("landing shows the promise, a free-week button and an example day", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "the landing is the first screen on phones");
  const landing = page.getByTestId("landing").filter({ visible: true });
  await expect(landing.getByRole("heading", { level: 1 })).toHaveText("A week of Indian home meals, sized to your macros.");
  await expect(landing).toContainText("First week free · No sign-up");
  await expect(landing).toContainText("Example day");
  await expect(landing).toContainText("596 Indian and everyday dishes");
  const start = landing.getByTestId("landing-start");
  await expect(start).toHaveText(/Plan my free week/);
  const box = await start.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  await start.click();
  await expect(page.getByTestId("generate")).toBeVisible();
});

test("quick setup shows diet, goal and meals up front", async ({ page }) => {
  await startSetup(page);
  await expect(page.getByTestId("mode-week")).toHaveText("Week plan");
  await expect(page.getByTestId("mode-single")).toHaveText("One meal");
  await expect(page.getByTestId("mode-week")).toHaveAttribute("aria-checked", "true");

  // Diet: four big buttons, Non-veg by default.
  for (const [id, label] of [["vegetarian", "Veg"], ["eggetarian", "Veg + egg"], ["no_preference", "Non-veg"], ["vegan", "Vegan"]]) {
    await expect(page.getByTestId(`diet-${id}`)).toHaveText(label);
  }
  await expect(page.getByTestId("diet-no_preference")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("diet-vegetarian").click();
  await expect(page.getByTestId("diet-vegetarian")).toHaveAttribute("aria-checked", "true");

  // Goal: the three presets with their calories.
  await expect(page.getByTestId("goal-weight_management")).toContainText("Lose fat1,700 kcal");
  await expect(page.getByTestId("goal-balanced")).toContainText("Stay fit2,100 kcal");
  await expect(page.getByTestId("goal-high_protein")).toContainText("Build muscle2,600 kcal");
  await expect(page.getByTestId("goal-balanced")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("goal-weight_management").click();
  await expect(page.getByTestId("goal-weight_management")).toHaveAttribute("aria-checked", "true");

  // Meals each day: at least two stay on.
  for (const s of ["breakfast", "lunch", "dinner"]) await expect(page.getByTestId(`slot-${s}`)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("slot-snack")).toHaveAttribute("aria-pressed", "false");
  await page.getByTestId("slot-breakfast").click();
  await expect(page.getByTestId("slot-lunch")).toBeDisabled();
  for (const id of ["diet-vegan", "goal-balanced", "slot-dinner", "mode-single", "step-pantry-toggle", "more-options-toggle"]) {
    expect((await page.getByTestId(id).boundingBox())!.height, id).toBeGreaterThanOrEqual(44);
  }

  // One meal swaps the cadence for a single meal pick.
  await page.getByTestId("mode-single").click();
  await expect(page.getByText("Which meal?")).toBeVisible();
  await expect(page.getByTestId("step-cadence")).toHaveCount(0);
  await page.getByTestId("single-breakfast").click();
  await expect(page.getByTestId("generate")).toHaveText("Suggest 3 breakfast dishes");
});

test("a fresh visitor plans a week without typing anything", async ({ page }) => {
  await startSetup(page);
  await expect(page.getByTestId("step-pantry-summary")).toHaveText("Everyday Indian kitchen · 34 items");
  await expect(page.getByTestId("generate")).toBeEnabled();
  const [req] = await Promise.all([page.waitForRequest("**/api/week/stream"), page.getByTestId("generate").click()]);
  const ingredients: string[] = req.postDataJSON().preferences.ingredients;
  expect(ingredients).toHaveLength(34);
  expect(ingredients).toContain("eggs");
  await expect(page.getByTestId("meal-cell").first()).toBeVisible({ timeout: 30_000 });
});

test("the everyday pantry follows the diet until it's edited, and persists", async ({ page }) => {
  await startSetup(page);
  await page.getByTestId("diet-vegan").click();
  const summary = page.getByTestId("step-pantry-summary");
  await expect(summary).toHaveText(/^Everyday Indian kitchen · \d+ items$/);
  await openStep(page, "pantry");
  await expect(page.getByTestId("ingredients-chip").filter({ hasText: /^paneer$/ })).toHaveCount(0);
  await page.getByTestId("diet-eggetarian").click();
  await expect(page.getByTestId("ingredients-chip").filter({ hasText: /^eggs$/ })).toHaveCount(1);
  const count = await page.getByTestId("ingredients-chip").count();

  // Edited by hand: a diet change no longer replaces it.
  await page.getByRole("button", { name: "Remove onion" }).click();
  await expect(summary).toHaveText(new RegExp(`^${count - 1} items: `));
  await page.getByTestId("diet-no_preference").click();
  await expect(page.getByTestId("ingredients-chip")).toHaveCount(count - 1);

  await page.reload();
  await startSetup(page);
  await expect(page.getByTestId("diet-no_preference")).toHaveAttribute("aria-checked", "true");
  await expect(summary).toHaveText(new RegExp(`^${count - 1} items: `));
});

test("More options holds exact macros, style, requests and exclusions", async ({ page }) => {
  await startSetup(page);
  await expect(page.getByTestId("more-options")).toHaveAttribute("data-open", "false");
  await expect(page.getByTestId("more-options-summary")).toHaveText("Exact macros, cuisines, cook time, allergies, requests");
  await expect(page.getByTestId("step-macros")).toBeHidden();
  await page.getByTestId("more-options-toggle").click();
  await expect(page.getByTestId("step-macros")).toHaveAttribute("data-open", "true");
  await expect(page.getByTestId("macro-ledger").or(page.getByTestId("macros-readonly"))).toBeVisible();
  await expect(page.getByTestId("cadence-split")).toBeVisible();
  await openStep(page, "request");
  await expect(page.getByTestId("request-input").or(page.getByTestId("lock-special-requests"))).toBeVisible();
  await openStep(page, "exclusions");
  const allergies = page.getByTestId("allergies-input");
  await allergies.fill("dairy");
  await allergies.press("Enter");
  await expect(page.getByTestId("more-options-summary")).toContainText("1 exclusion");
  // The untouched pantry drops what the allergy rules out.
  await expect(page.getByTestId("step-pantry-summary")).toHaveText("Everyday Indian kitchen · 30 items");
});

async function failWith(page: Page, field: string, message: string) {
  await page.route("**/api/week/stream", (route) =>
    route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "invalid_input", message: "Some preferences need fixing.", fields: [{ field, message }] } }),
    }),
  );
}

test("a backend field error opens the section that holds the field", async ({ page }) => {
  await startSetup(page);
  await failWith(page, "allergies[0]", "That allergy isn't recognised.");
  await page.getByTestId("generate").click();
  await expect(page.getByTestId("more-options")).toHaveAttribute("data-open", "true");
  await expect(page.getByTestId("step-exclusions")).toHaveAttribute("data-open", "true");
  await expect(page.getByText("That allergy isn't recognised.")).toBeInViewport();

  await page.unroute("**/api/week/stream");
  await failWith(page, "ingredients", "Add at least one real food.");
  await page.getByTestId("generate").click();
  await expect(page.getByTestId("step-pantry")).toHaveAttribute("data-open", "true");
  await expect(page.getByText("Ingredients: Add at least one real food.")).toBeVisible();
});

test("the plan button never sits over a setup control on phones", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "phone layout");
  await startSetup(page);
  const overlaps = async () => {
    const bar = (await page.getByTestId("studio-cta").boundingBox())!;
    const controls = page.locator("#studio button:visible, #studio input:visible, #studio textarea:visible").filter({ hasNot: page.getByTestId("generate") });
    const bad: string[] = [];
    for (const box of await controls.evaluateAll((els) =>
      els.filter((e) => !e.closest('[data-testid="studio-cta"]')).map((e) => ({ ...e.getBoundingClientRect().toJSON(), name: e.getAttribute("data-testid") ?? e.textContent?.slice(0, 30) })),
    )) {
      if (box.height > 0 && box.y + box.height > bar.y + 0.5) bad.push(String(box.name));
    }
    // And at the first screen nothing is drawn on top of the last control.
    const more = (await page.getByTestId("more-options-toggle").boundingBox())!;
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('[data-testid="studio-cta"]') !== null, [more.x + 10, more.y + more.height - 4]);
    if (hit) bad.push("covered: more-options-toggle");
    return bad;
  };
  expect(await overlaps()).toEqual([]);
  await page.getByTestId("step-pantry-toggle").click();
  await page.getByTestId("more-options-toggle").click();
  await openStep(page, "exclusions");
  expect(await overlaps()).toEqual([]);
  // The last control can be reached and is not under the bar after scrolling to it.
  const last = page.getByTestId("avoid-input");
  await last.scrollIntoViewIfNeeded();
  const box = (await last.boundingBox())!;
  const bar = (await page.getByTestId("studio-cta").boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
});

test("quick setup has no serious accessibility violations", async ({ page }) => {
  await startSetup(page);
  expect(await axeViolations(page)).toEqual([]);
  await page.getByTestId("step-pantry-toggle").click();
  await page.getByTestId("more-options-toggle").click();
  expect(await axeViolations(page)).toEqual([]);
  await page.getByTestId("mode-single").click();
  expect(await axeViolations(page)).toEqual([]);
});
