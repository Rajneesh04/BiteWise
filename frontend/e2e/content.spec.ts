import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

// Content, feedback and metrics pages. Feedback and admin endpoints are route-mocked where the
// test is about the UI; one test uses the real backend's admin API when it is available.

async function seriousViolations(page: Page) {
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"), undefined, { timeout: 5_000 }).catch(() => {});
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  return r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`);
}

/** Captures product events instead of sending them to the backend. */
async function captureEvents(page: Page) {
  const events: { name: string; props?: Record<string, unknown>; path?: string }[] = [];
  await page.route("**/api/events", async (route) => {
    events.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  return events;
}

const SUMMARY = {
  generated_at: "2026-11-04T06:30:00Z",
  days: 7,
  totals: { visitors: 1234, guests: 900, members: 120, weeks: 410, meal_swaps: 77, dishes: 55, feedback: 9 },
  daily: Array.from({ length: 7 }, (_, i) => ({
    date: `2026-11-0${i + 1}`,
    visitors: 100 + i * 10,
    new_guests: 50 + i,
    sign_ups: i,
    active_members: 10 + i,
    weeks_guest: 20 + i,
    weeks_member: 5 + i,
    meal_swaps: 3,
    dishes: 2,
    quota_hits: 4,
    paywall_views: 1,
    feedback: i % 2,
  })),
  funnel: { visited: 1000, first_week: 400, hit_guest_limit: 200, signed_up: 100, second_week: 50 },
  retention: { signups: 100, returned_d1: 40, returned_d7: 25 },
  pay_interest: { yes: 12, no: 36 },
  quota_hits_by_kind: { week: 30, meal_swap: 5, dish: 2, substitution: 1 },
  events_by_name: { page_view: 5000, feedback_open: 20, pdf_download: 70 },
};

const feedbackItem = (id: number) => ({
  id,
  ts: "2026-11-03T10:00:00Z",
  rating: id % 5 || 5,
  category: id % 2 ? "bug" : "idea",
  message: `Feedback message number ${id}`,
  contact: id === 50 ? "cook@example.com" : null,
  page: "/",
  plan_id: null,
  who: id % 2 ? "member" : "guest",
  email: id % 2 ? "member@example.com" : undefined,
});

async function mockAdmin(page: Page) {
  const summaryCalls: string[] = [];
  await page.route("**/api/admin/summary**", async (route) => {
    const days = new URL(route.request().url()).searchParams.get("days") ?? "30";
    summaryCalls.push(days);
    await route.fulfill({ json: { ...SUMMARY, days: Number(days) } });
  });
  await page.route("**/api/admin/feedback**", async (route) => {
    const before = new URL(route.request().url()).searchParams.get("before");
    if (!before) await route.fulfill({ json: { items: [50, 49, 48].map(feedbackItem), next_before: 48 } });
    else await route.fulfill({ json: { items: [47, 46].map(feedbackItem), next_before: null } });
  });
  return summaryCalls;
}

test.beforeEach(async ({ page }) => {
  await captureEvents(page);
});

// ---------- legal and content pages ----------

test("privacy and terms describe accounts, cookies and server storage", async ({ page }) => {
  await page.goto("/privacy");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Privacy");
  await expect(page.getByText("Last updated 5 November 2026")).toBeVisible();
  for (const h of ["Signing in with Google", "Cookies", "What we store on our servers", "The AI that writes recipes", "How long we keep it", "Age", "Grievances"]) {
    await expect(page.getByRole("heading", { level: 2, name: h, exact: true })).toBeVisible();
  }
  const privacy = await page.locator("article").innerText();
  for (const cookie of ["mg_session", "mg_guest", "mg_nonce"]) expect(privacy).toContain(cookie);
  expect(privacy).toContain("Render");
  expect(privacy).toContain("Anthropic");
  expect(privacy).toContain("the dishes you save and your past weeks, kept in your account");
  expect(privacy).not.toMatch(/no accounts|sets no cookies|don.t store your plans|no database/i);

  await page.goto("/terms");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Terms of use");
  for (const h of ["Accounts", "Free usage limits", "Fair use and abuse", "Not medical advice", "Availability", "Ending your use", "Governing law and contact"]) {
    await expect(page.getByRole("heading", { level: 2, name: h, exact: true })).toBeVisible();
  }
  const terms = await page.locator("article").innerText();
  expect(terms).toContain("laws of India");
  expect(terms).not.toMatch(/needs no account/i);

  await page.goto("/disclaimer");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Health disclaimer");
  await expect(page.getByText("Last updated 4 November 2026")).toBeVisible();
});

test("footer links every content page", async ({ page }) => {
  await page.goto("/terms");
  const nav = page.getByRole("navigation", { name: "Legal" });
  for (const [name, href] of [
    ["Pricing", "/pricing"],
    ["Contact", "/contact"],
    ["Privacy", "/privacy"],
    ["Terms", "/terms"],
    ["Disclaimer", "/disclaimer"],
  ]) {
    await expect(nav.getByRole("link", { name, exact: true })).toHaveAttribute("href", href);
  }
  await nav.getByRole("link", { name: "Pricing", exact: true }).click();
  await expect(page).toHaveURL(/\/pricing$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pricing");
});

test("pricing compares guest and free account, with no prices", async ({ page }) => {
  await page.goto("/pricing");
  await expect(page.getByRole("heading", { level: 2, name: "Guest", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Free account", exact: true })).toBeVisible();
  const table = page.getByTestId("pricing-table");
  await expect(table.getByRole("row", { name: /Weekly meal plans/ })).toContainText("1 free week");
  await expect(table.getByRole("row", { name: /Weekly meal plans/ })).toContainText("4 weeks every 30 days");
  await expect(table.getByRole("row", { name: /Calories and macros/ })).toContainText("Sign in to unlock");
  await expect(page.getByRole("heading", { name: /Paid packs are coming/ })).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(/₹|\$\d|INR/);
  // No horizontal page scroll (the table scrolls inside its own box on phones).
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.getByTestId("pricing-feedback").click();
  await expect(page.getByTestId("feedback-dialog")).toBeVisible();
});

test("contact page covers email, feedback, response time and deletion", async ({ page }) => {
  await page.goto("/contact");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Contact");
  for (const h of ["Feedback and bug reports", "Response time", "Deleting your account"]) {
    await expect(page.getByRole("heading", { level: 2, name: h })).toBeVisible();
  }
  // Without BITEWISE_CONTACT_EMAIL the page points to the feedback form, not to missing details.
  const text = await page.locator("article").innerText();
  expect(text).not.toContain("contact details on this website");
});

test("robots keeps crawlers out of /admin", async ({ request }) => {
  const robots = await (await request.get("/robots.txt")).text();
  expect(robots).toContain("Disallow: /api/");
  expect(robots).toContain("Disallow: /admin");
});

// ---------- feedback ----------

test("feedback dialog sends a message and shows thanks", async ({ page }) => {
  const events = await captureEvents(page);
  let body: Record<string, unknown> | null = null;
  await page.route("**/api/feedback", async (route) => {
    body = route.request().postDataJSON();
    expect(route.request().headers()["content-type"]).toContain("application/json");
    await route.fulfill({ status: 201, json: { ok: true } });
  });
  await page.goto("/contact");
  await page.getByTestId("feedback-open").click();
  const dialog = page.getByTestId("feedback-dialog");
  await expect(dialog).toBeVisible();
  await expect.poll(() => events.map((e) => e.name)).toContain("feedback_open");
  expect(events.find((e) => e.name === "feedback_open")?.path).toBe("/contact");

  // Message and category are required.
  await page.getByTestId("feedback-submit").click();
  await expect(dialog.getByText("Pick what this is about.")).toBeVisible();
  await expect(dialog.getByText("Write a short message.")).toBeVisible();
  expect(body).toBeNull();

  await dialog.locator("label", { has: page.getByTestId("feedback-rating-4") }).click();
  await expect(dialog.getByRole("radio", { name: "4 of 5, Very good" })).toBeChecked();
  await dialog.getByText("Dish quality").click();
  await page.getByTestId("feedback-message").fill("The dal was great, the dosa batter needed more rest.");
  await expect(dialog.getByText("52 / 2000")).toBeVisible();
  await page.getByTestId("feedback-contact").fill("cook@example.com");
  expect(await seriousViolations(page)).toEqual([]);
  await page.getByTestId("feedback-submit").click();
  await expect(page.getByTestId("feedback-sent")).toBeVisible();
  expect(body).toEqual({ rating: 4, category: "dish", message: "The dal was great, the dosa batter needed more rest.", contact: "cook@example.com", page: "/contact" });

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("feedback-open")).toBeFocused();
});

test("feedback dialog explains rate limits and field errors", async ({ page }) => {
  let status = 429;
  await page.route("**/api/feedback", (route) =>
    status === 429
      ? route.fulfill({ status: 429, json: { error: { code: "rate_limited", message: "Too many", retry_after_secs: 600 } } })
      : route.fulfill({ status: 400, json: { error: { code: "invalid_input", message: "bad", fields: [{ field: "message", message: "too long" }] } } }),
  );
  await page.goto("/privacy");
  await page.getByTestId("feedback-open").click();
  const dialog = page.getByTestId("feedback-dialog");
  await dialog.getByText("Bug", { exact: true }).click();
  await page.getByTestId("feedback-message").fill("Something broke");
  await page.getByTestId("feedback-submit").click();
  await expect(page.getByTestId("feedback-error")).toContainText("try again in about 10 minutes");
  status = 400;
  await page.getByTestId("feedback-submit").click();
  await expect(dialog.getByText("Write a message of up to 2000 characters.")).toBeVisible();
  await expect(page.getByTestId("feedback-message")).toHaveValue("Something broke");
});

// ---------- admin ----------

test("admin is not found for a guest", async ({ page }) => {
  await page.goto("/admin");
  await expect(page.getByTestId("admin-not-found")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Not found");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await expect(page.getByTestId("admin-dashboard")).toHaveCount(0);
});

test("admin dashboard shows totals, charts, funnel and feedback", async ({ page }) => {
  const calls = await mockAdmin(page);
  await page.goto("/admin");
  await expect(page.getByTestId("admin-dashboard")).toBeVisible();
  await expect(page.getByTestId("admin-totals")).toContainText("1,234");
  for (const id of ["chart-visitors", "chart-weeks", "chart-signups"]) await expect(page.getByTestId(id).locator("svg")).toBeVisible();
  await expect(page.getByTestId("chart-weeks")).toContainText("Guest");
  await expect(page.getByTestId("chart-weeks")).toContainText("Member");
  await expect(page.getByTestId("admin-daily").locator("tbody tr")).toHaveCount(7);
  await expect(page.getByTestId("admin-funnel").getByRole("row", { name: /Planned a first week/ })).toContainText("40%");
  await expect(page.getByTestId("admin-funnel").getByRole("row", { name: /Signed up/ })).toContainText("50%");
  await expect(page.getByTestId("admin-retention")).toContainText("25%");
  await expect(page.getByTestId("admin-pay")).toContainText("25%");
  await expect(page.getByTestId("admin-quota")).toContainText("Weeks");
  await expect(page.getByTestId("admin-events")).toContainText("page_view");

  await expect(page.getByTestId("admin-feedback-item")).toHaveCount(3);
  await page.getByTestId("admin-feedback-more").click();
  await expect(page.getByTestId("admin-feedback-item")).toHaveCount(5);
  await expect(page.getByTestId("admin-feedback-more")).toHaveCount(0);

  await page.getByTestId("admin-range-7").click();
  await expect.poll(() => calls).toContain("7");
  await expect(page.getByTestId("admin-totals")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("admin dashboard with the real backend for an admin", async ({ page }) => {
  const login = await page.request.post("/api/auth/dev", { data: { email: "admin@example.com", name: "Admin" } });
  test.skip(!login.ok(), "dev login is not available on this backend/frontend");
  const probe = await page.request.get("/api/admin/summary?days=30");
  test.skip(probe.status() !== 200, "backend does not treat admin@example.com as admin (set BITEWISE_ADMIN_EMAILS=admin@example.com)");
  await page.goto("/admin");
  await expect(page.getByTestId("admin-dashboard")).toBeVisible();
  await expect(page.getByTestId("admin-totals")).toBeVisible();
  await expect(page.getByTestId("admin-feedback")).toBeVisible();
});

// ---------- accessibility ----------

test("no serious accessibility violations on content pages", async ({ page }) => {
  await mockAdmin(page);
  for (const path of ["/pricing", "/contact", "/privacy", "/admin"]) {
    await page.goto(path);
    if (path === "/admin") await expect(page.getByTestId("admin-feedback-item").first()).toBeVisible();
    expect(await seriousViolations(page), path).toEqual([]);
  }
});
