import { test, expect, type Page } from "@playwright/test";

/**
 * Two brands in one company OS (Phase 7, scenario B in the browser): the switcher, per-brand studio lists, the brands
 * page with the seven destinations. Runs as the second test user (its own per-user rate limit).
 */
const USER = { email: "other@example.test", password: "other-password-2" };
async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(USER.email);
  await page.getByLabel("Password").fill(USER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/overview/);
}
const brand = (page: Page, name: string) => page.getByRole("group", { name: "Brand" }).getByRole("button", { name });
/** clicks a server-action button and waits until the action has answered and the page has settled */
async function act(page: Page, click: () => Promise<void>) {
  await Promise.all([page.waitForResponse((r) => r.request().method() === "POST"), click()]);
  await page.waitForLoadState("networkidle");
}

test("brands: the switcher drives the studio; a personal script stays in the personal brand", async ({ page }) => {
  test.setTimeout(180_000);
  await page.waitForTimeout(61_000); // the accessibility spec (same test user) spends the per-minute request allowance
  await login(page);

  // both brands exist; Ampassador is primary and selected by default
  await expect(brand(page, "Ampassador")).toHaveAttribute("aria-pressed", "true");
  await expect(brand(page, "Theodoros Ampas")).toHaveAttribute("aria-pressed", "false");

  await page.goto("/brands");
  await expect(page.locator('[data-brand="ampassador"]')).toContainText("company brand");
  await expect(page.locator('[data-brand="theodoros-ampas"]')).toContainText("personal brand");
  await expect(page.locator("[data-destination]")).toHaveCount(7);
  for (const d of ["linkedin", "instagram", "facebook", "youtube", "tiktok", "x", "threads"]) await expect(page.locator(`[data-destination="${d}"]`)).toHaveCount(1);

  // switch to the personal brand and make a script there
  await act(page, () => brand(page, "Theodoros Ampas").click());
  await expect(brand(page, "Theodoros Ampas")).toHaveAttribute("aria-pressed", "true");
  await page.goto("/factory/scripts");
  await expect(page.getByText("Content studio · Theodoros Ampas")).toBeVisible();
  const idea = `What I learned running my own tool on real data ${Date.now()}`;
  await page.getByLabel("Idea (becomes the hook)").fill(idea);
  await page
    .getByLabel(/^Evidence:/)
    .fill("I ran my research importer on real, hand-picked data. It dropped 12 of 21 lines. Every automated test had passed.");
  await page.getByLabel("Source of the evidence").fill("my notes, Nov 2026");
  await act(page, () => page.getByRole("button", { name: "Assemble from my words" }).click());
  await expect(page).toHaveURL(/\/factory\/scripts\?id=/);
  await expect(page.getByText(idea).first()).toBeVisible();

  // the company brand's studio does not list it
  await act(page, () => brand(page, "Ampassador").click());
  await expect(brand(page, "Ampassador")).toHaveAttribute("aria-pressed", "true");
  await page.goto("/factory/scripts");
  await expect(page.getByText("Content studio · Ampassador")).toBeVisible();
  await expect(page.getByText(idea)).toHaveCount(0);

  // and back: it is still the personal brand's
  await act(page, () => brand(page, "Theodoros Ampas").click());
  await page.goto("/factory/scripts");
  await expect(page.getByText(idea).first()).toBeVisible();
});
