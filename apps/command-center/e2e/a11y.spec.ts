import { test, expect, type Page } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";

/**
 * Accessibility regression (axe-core, WCAG 2.1 A/AA) over the redesigned shell and the main work surfaces, in light
 * and dark colour schemes, at desktop and phone width. Serious and critical violations fail the test.
 */
// The second test user, so this spec's page loads count against its own per-user rate limit (240 requests per clock
// minute) and never push the acceptance flow that follows, which signs in as the owner, over it. Read-only: it creates nothing.
const OWNER = { email: "other@example.test", password: "other-password-2" };
async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/overview/);
}
const PAGES = ["/overview", "/factory/research", "/factory/scripts", "/factory/production", "/factory/styles", "/approvals", "/factory/calendar", "/publishing", "/inbox"];

for (const scheme of ["light", "dark"] as const) {
  test(`no serious accessibility violations (${scheme})`, async ({ browser }) => {
    test.setTimeout(180_000);
    const ctx = await browser.newContext({ colorScheme: scheme, viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await login(page);
    const found: string[] = [];
    for (const url of PAGES) {
      await page.goto(url);
      await page.waitForLoadState("networkidle");
      const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      for (const v of r.violations.filter((x) => x.impact === "serious" || x.impact === "critical"))
        found.push(`${url}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.target.join(" ")}`);
    }
    expect(found).toEqual([]);
    await ctx.close();
  });
}

test("the phone layout has a menu instead of a wrapped nav, and no page scrolls sideways", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await login(page);
  for (const url of PAGES) {
    await page.goto(url);
    await page.waitForLoadState("networkidle");
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(sw, `${url} is ${sw}px wide on a 390px screen`).toBeLessThanOrEqual(391);
  }
  await page.getByText("Menu", { exact: true }).click();
  await page.getByRole("link", { name: "Approvals" }).click();
  await expect(page).toHaveURL(/\/approvals/);
  await expect(page.getByRole("link", { name: "Approvals" })).toHaveCount(0); // the menu closed: the sidebar is hidden on phones
  await ctx.close();
});
