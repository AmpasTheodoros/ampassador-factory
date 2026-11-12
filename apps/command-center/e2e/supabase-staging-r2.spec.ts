import { test, expect, type Page, type Browser } from "@playwright/test";

/**
 * LIVE R2 checks against the protected Preview (run through e2e/run-supabase-staging.mts-style harness with STAGING_* set).
 * Synthetic users and synthetic content only. Nothing here can send, publish or write to NetworkRadar: the Preview's
 * NetworkRadar credential is a server-enforced read-only key bound to one real workspace (never a test workspace), the
 * model never receives relationship records (AAF_RELATIONSHIP_AI is off), and the tools are copy-only.
 */
const env = process.env;
const A = { email: env.STAGING_USER_A_EMAIL ?? "", password: env.STAGING_USER_A_PASSWORD ?? "" };
const V = { email: env.STAGING_VIEWER_EMAIL ?? "", password: env.STAGING_VIEWER_PASSWORD ?? "" };
test.skip(!env.STAGING_BASE_URL || !A.email, "Supabase staging is not configured: this suite has NOT been run");
const headers = env.STAGING_BYPASS_SECRET ? { "x-vercel-protection-bypass": env.STAGING_BYPASS_SECRET } : {};
test.use({ baseURL: env.STAGING_BASE_URL, extraHTTPHeaders: headers });

async function signIn(page: Page, who: { email: string; password: string }) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Password").fill(who.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/overview/);
}
const ctx = (browser: Browser) => browser.newContext({ baseURL: env.STAGING_BASE_URL, extraHTTPHeaders: headers });

const evidence = "Synthetic live check: a draft that cites a record that does not exist is discarded. Approval only releases the text.";
const imported = {
  kind: "aaf_personal_cli_result",
  version: 1,
  task: "content_idea",
  runtime: "claude_cli_personal",
  provider: "claude-code-cli",
  model: "synthetic-live-check",
  ok: true,
  latencyMs: 1000,
  billing: { kind: "personal_subscription", reportedUsd: null, note: "synthetic" },
  createdAt: "2026-11-10T00:00:00.000Z",
  input: { evidence, channel: "linkedin", format: "text" },
  output: {
    hook: "Synthetic live check hook.",
    body: "Synthetic live check body: a draft citing a missing record is discarded.",
    evidenceUsed: ["Synthetic live check: a draft that cites a record that does not exist is discarded."],
    claimsToVerify: [],
  },
};

test.describe.serial("R2 on the protected Preview (live)", () => {
  test("Cloud API configured with the direct Anthropic key: shown as available with its model; nothing else claims to work; ineligible choices refused by the server", async ({
    page,
  }) => {
    await signIn(page, A);
    await page.goto("/settings");
    const rows = page.locator("li");
    const api = rows.filter({ hasText: "Cloud API" });
    await expect(api.getByText("Available", { exact: true })).toBeVisible();
    await expect(api.getByText("claude-haiku-5-5")).toBeVisible();
    await expect(api.getByText(/Anthropic API, called directly/)).toBeVisible();
    await expect(rows.filter({ hasText: "Local Model" }).getByText("Not available here")).toBeVisible();
    await expect(rows.filter({ hasText: "Personal CLI" }).getByText("Terminal only")).toBeVisible();
    await expect(page.getByText("Available", { exact: true })).toHaveCount(1); // only the configured API, nothing else claims to work
    await expect(page.locator('option[value="local"]')).toBeDisabled();
    await page.locator('option[value="local"]').evaluate((o) => o.removeAttribute("disabled"));
    await page.locator("#runtime").selectOption("local");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator("p[role=alert]")).toContainText("Not available on a hosted deployment");
  });

  // The Preview binds NetworkRadar to one real workspace (AAF_NETWORKRADAR_WORKSPACE_ID), and the suite's owner always
  // gets a fresh test workspace, so it must be refused. Without the binding (e.g. after a rollback that removes the
  // variables) the refusal reads "not configured" instead. Either way: no relationship data, no draft form.
  const nrRefused = /NetworkRadar is connected to a different workspace\.|NetworkRadar is not configured/;
  test("NetworkRadar for a workspace it is not bound to: refused, no data, no generate form", async ({ page }) => {
    await signIn(page, A);
    await page.goto("/network");
    await expect(page.getByText(nrRefused)).toBeVisible();
    await expect(page.getByText(/Priority 1/)).toHaveCount(0);
    await expect(page.getByText(/From NetworkRadar, read/)).toHaveCount(0);
    await page.goto("/network/some-person-id");
    await expect(page.getByText(nrRefused)).toBeVisible();
    await expect(page.getByRole("button", { name: "Generate follow-up" })).toHaveCount(0);
  });

  test("personal CLI import, edit before approval, approve for copying: nothing sent or published", async ({ page }) => {
    await signIn(page, A);
    await page.goto("/settings");
    await page.getByLabel(/Import a personal CLI result/).fill(JSON.stringify(imported));
    await page.getByRole("button", { name: "Import for review" }).click();
    await expect(page).toHaveURL(/\/approvals\?id=/);
    await expect(page.getByText("personal Claude CLI (imported)")).toBeVisible();
    await page.getByLabel(/Edit the text/).fill("Synthetic live check, edited before approval.");
    await page.getByRole("button", { name: "Save edit" }).click();
    await expect(page.locator("pre").getByText("Synthetic live check, edited before approval.")).toBeVisible();
    await expect(page.getByText(/edited by you/)).toBeVisible();
    await page.getByRole("button", { name: /Approve for copying/ }).click();
    await expect(page.getByText(/Nothing was sent or published/)).toBeVisible();
  });

  test("a tampered import is refused", async ({ page }) => {
    await signIn(page, A);
    await page.goto("/settings");
    const bad = { ...imported, output: { ...imported.output, evidenceUsed: ["Saved a client 40 hours a week."] } };
    await page.getByLabel(/Import a personal CLI result/).fill(JSON.stringify(bad));
    await page.getByRole("button", { name: "Import for review" }).click();
    await expect(page.locator("p[role=alert]")).toContainText("fails a check");
  });

  test("a viewer sees no import form, no runtime selector and no relationship data", async ({ browser }) => {
    test.skip(!V.email, "no viewer user configured");
    const c = await ctx(browser);
    const p = await c.newPage();
    await signIn(p, V);
    await p.goto("/settings");
    await expect(p.getByLabel(/Import a personal CLI result/)).toHaveCount(0);
    await expect(p.locator("#runtime")).toHaveCount(0);
    await p.goto("/network");
    await expect(p.getByText("Relationship data is limited to the workspace owner or an admin.")).toBeVisible();
    await c.close();
  });
});
