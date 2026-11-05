import { expect, type BrowserContext, type Page } from "@playwright/test";

/** Steps that sit under "More options" in quick setup. */
const ADVANCED_STEPS = ["macros", "diet", "request", "exclusions"];

/**
 * Makes a setup section visible and open: the always-visible essentials (goal, cadence, slot) need
 * nothing, "pantry" expands the pantry editor, the rest open "More options" and then their step.
 */
export async function openStep(page: Page, id: string) {
  await leaveLanding(page);
  if (ADVANCED_STEPS.includes(id)) {
    const more = page.getByTestId("more-options");
    if ((await more.getAttribute("data-open")) !== "true") await page.getByTestId("more-options-toggle").click();
    await expect(more).toHaveAttribute("data-open", "true");
  }
  const step = page.getByTestId(`step-${id}`);
  if ((await step.getAttribute("data-open")) !== "true") await page.getByTestId(`step-${id}-toggle`).click();
  await expect(step).toHaveAttribute("data-open", "true");
}

/**
 * Adds ingredients in the pantry editor. A fresh visitor's prefilled everyday pantry is cleared
 * first, so the pantry is exactly `text` as it was before the prefill existed.
 */
export async function addIngredients(page: Page, text = "paneer, spinach, basmati rice, rolled oats, banana, chickpeas, tomatoes, onion") {
  await openStep(page, "pantry");
  if ((await page.getByTestId("step-pantry-summary").textContent())?.startsWith("Everyday Indian kitchen")) {
    await page.getByTestId("clear-ingredients").click();
  }
  const input = page.getByTestId("ingredients-input");
  await input.fill(text);
  await input.press("Enter");
}

export async function planWeek(page: Page) {
  await leaveLanding(page);
  await addIngredients(page);
  await page.getByTestId("generate").click();
  await expect(page.getByTestId("meal-cell").first()).toBeVisible({ timeout: 30_000 });
}

export const cell = (page: Page, day: number, slot: string) => page.locator(`[data-testid="meal-cell"][data-day="${day}"][data-slot="${slot}"]`);

/** A fresh member address per call, so member quotas don't carry over between tests. */
export function memberEmail(tag = "member"): string {
  return `${tag}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}

/**
 * Sign in through the dev route (BITEWISE_DEV_LOGIN=1) with the page's cookies, then reload so the
 * app picks up the session. Never use admin@example.com here: that address is an admin.
 */
export async function signIn(page: Page, email = memberEmail(), name = "Test Cook") {
  const res = await page.request.post("/api/auth/dev", { data: { email, name } });
  expect(res.status(), await res.text()).toBe(200);
  await page.reload();
  await expect(page.getByTestId("account-button")).toBeVisible();
  return email;
}

/**
 * Replace Google's GIS script with a stub, so tests never reach accounts.google.com. The stub
 * button calls the configured callback with `window.__gisCredential` (default: an invalid token).
 */
export async function stubGoogle(context: BrowserContext) {
  await context.route("https://accounts.google.com/**", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `
        window.google = { accounts: { id: {
          initialize(c) { window.__gisConfig = c; },
          renderButton(el, o) {
            const b = document.createElement("button");
            b.type = "button";
            b.textContent = "Sign in with Google";
            b.dataset.testid = "gis-stub";
            b.onclick = () => { o.click_listener && o.click_listener(); window.__gisConfig.callback({ credential: window.__gisCredential || "stub-credential" }); };
            el.appendChild(b);
          },
          disableAutoSelect() {},
        } } };`,
    }),
  );
}

/** Waits until no CSS animation or transition is running, so contrast is measured on final colours. */
export async function settleAnimations(page: Page): Promise<void> {
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"), undefined, { timeout: 5_000 }).catch(() => {});
}

/** Serious and critical axe violations on the current page. */
export async function axeViolations(page: Page): Promise<string[]> {
  await settleAnimations(page);
  const { default: AxeBuilder } = await import("@axe-core/playwright");
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  return r.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`);
}

/** Gets past the landing screen when it's shown (fresh phone visitors), so quick setup is in view. */
export async function startSetup(page: Page) {
  const start = page.getByTestId("landing-start").filter({ visible: true });
  await expect(start.or(page.getByTestId("generate").filter({ visible: true })).first()).toBeVisible();
  if (await start.count()) await start.first().click();
  await expect(page.getByTestId("generate")).toBeVisible();
}

/** Clicks through the landing screen if it's showing; does nothing otherwise. */
async function leaveLanding(page: Page) {
  const start = page.getByTestId("landing-start").filter({ visible: true });
  if (await start.count()) await start.first().click();
}
