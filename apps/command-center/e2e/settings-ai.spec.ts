import { test, expect, type Page } from "@playwright/test";

const OTHER = { email: "other@example.test", password: "other-password-2" };

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OTHER.email);
  await page.getByLabel("Password").fill(OTHER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/overview/);
}

const evidence =
  "I built a check that discards any AI draft citing a record that does not exist. Approval only releases the text; nothing is sent.";
/** Synthetic: the shape the terminal command writes. Nothing here came from a model. */
const result = {
  kind: "aaf_personal_cli_result",
  version: 1,
  task: "content_idea",
  runtime: "claude_cli_personal",
  provider: "claude-code-cli",
  model: "fixture-model",
  ok: true,
  latencyMs: 1234,
  billing: { kind: "personal_subscription", reportedUsd: 0.01, note: "fixture" },
  createdAt: "2026-11-10T09:00:00.000Z",
  input: { evidence, channel: "linkedin", format: "text" },
  output: {
    hook: "Fixture hook about grounded drafts.",
    body: "Fixture body: a draft that cites a record that does not exist is discarded.",
    evidenceUsed: ["I built a check that discards any AI draft citing a record that does not exist."],
    claimsToVerify: [],
  },
};

test.describe.serial("AI runtime settings", () => {
  test("shows each runtime's real availability and billing; local cannot be chosen when not configured", async ({ page }) => {
    test.setTimeout(150_000);
    await page.waitForTimeout(61_000); // earlier suites spend the per-minute request allowance
    await login(page);
    await page.goto("/settings");
    const rows = page.locator("li");
    await expect(rows.getByText("Cloud API", { exact: true })).toBeVisible();
    await expect(rows.getByText("Local Model", { exact: true })).toBeVisible();
    await expect(rows.getByText("Personal CLI", { exact: true })).toBeVisible();
    await expect(page.getByText("Terminal only")).toBeVisible();
    await expect(page.getByText("Not configured").first()).toBeVisible();
    await expect(page.getByText("Available")).toHaveCount(0); // nothing is configured in the test runtime, so nothing claims to work
    await expect(page.locator('option[value="local"]')).toBeDisabled();
    // the server refuses it even if the form is tampered with
    await page.locator('option[value="local"]').evaluate((o) => o.removeAttribute("disabled"));
    await page.locator("#runtime").selectOption("local");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator("p[role=alert]")).toContainText("AAF_LLM_BASE_URL");
  });

  test("a personal CLI result is imported only as a proposal, labelled with its runtime and billing", async ({ page }) => {
    await login(page);
    await page.goto("/settings");
    await page.getByLabel(/Import a personal CLI result/).fill(JSON.stringify(result));
    await page.getByRole("button", { name: "Import for review" }).click();
    await expect(page).toHaveURL(/\/approvals\?id=/);
    await expect(page.getByText("personal Claude CLI (imported)")).toBeVisible();
    await expect(page.getByText(/your own Claude plan/)).toBeVisible();
    await expect(page.getByText("Evidence the post relies on")).toBeVisible();
    await page.getByLabel(/Edit the text/).fill("My own wording of this post, edited before approval.");
    await page.getByRole("button", { name: "Save edit" }).click();
    await expect(page.locator("pre").getByText("My own wording of this post, edited before approval.")).toBeVisible();
    await expect(page.getByText(/edited by you/)).toBeVisible();
    await page.getByRole("button", { name: /Approve for copying/ }).click();
    await expect(page.getByText(/Nothing was sent or published/)).toBeVisible();
  });

  test("a tampered import is refused", async ({ page }) => {
    await login(page);
    await page.goto("/settings");
    const bad = { ...result, output: { ...result.output, evidenceUsed: ["Saved the client 40 hours a week."] } };
    await page.getByLabel(/Import a personal CLI result/).fill(JSON.stringify(bad));
    await page.getByRole("button", { name: "Import for review" }).click();
    await expect(page.locator("p[role=alert]")).toContainText("fails a check");
  });
});
