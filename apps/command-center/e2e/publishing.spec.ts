import { test, expect, type Page } from "@playwright/test";

/**
 * Phase 1 publishing slice in the browser, against the e2e runtime's MOCK provider (AAF_PUBLISHER_FIXTURES=1, refused
 * on Vercel). Nothing here can reach Buffer or a social network.
 */
const OWNER = { email: "owner@example.test", password: "owner-password-1" };
const POST = "Phase 1 check: an approved post is scheduled only after a second, explicit confirmation.";

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/overview/);
}

const imported = {
  kind: "aaf_personal_cli_result",
  version: 1,
  task: "content_idea",
  runtime: "claude_cli_personal",
  provider: "claude-code-cli",
  model: "fixture-model",
  ok: true,
  latencyMs: 1000,
  billing: { kind: "personal_subscription", reportedUsd: 0, note: "fixture" },
  createdAt: "2026-11-10T09:00:00.000Z",
  input: {
    evidence: "I built a scheduling path that needs a second confirmation before anything reaches a provider.",
    channel: "x",
    format: "text",
  },
  output: {
    hook: "Fixture hook.",
    body: "Fixture body about a second confirmation.",
    evidenceUsed: ["I built a scheduling path that needs a second confirmation before anything reaches a provider."],
    claimsToVerify: [],
  },
};

test.describe.serial("publishing (mock provider)", () => {
  test("approved post -> X channel -> time -> double-confirmed approval -> provider status in the calendar", async ({ page }) => {
    test.setTimeout(180_000);
    await page.waitForTimeout(61_000); // earlier suites spend the per-minute request allowance
    await login(page);

    // an approved X post (released for copying)
    await page.goto("/settings");
    await page.getByLabel(/Import a personal CLI result/).fill(JSON.stringify(imported));
    await page.getByRole("button", { name: "Import for review" }).click();
    await expect(page).toHaveURL(/\/approvals\?id=/);
    await page.getByLabel(/Edit the text/).fill(POST);
    await page.getByRole("button", { name: "Save edit" }).click();
    await expect(page.locator("pre").getByText(POST)).toBeVisible(); // the edit is a new proposal; wait for it
    await page.getByRole("button", { name: /Approve for copying/ }).click();
    await expect(page.getByText(/Nothing was sent or published/)).toBeVisible();

    // channels come from the provider
    await page.goto("/publishing");
    await expect(page.getByText("MOCK PROVIDER")).toBeVisible();
    await page.getByRole("button", { name: "Read channels from the provider" }).click();
    await expect(page.getByText("@mock_account (test)").first()).toBeVisible();
    await expect(page.getByText("canonical")).toBeVisible();
    // accounts start without a brand: the owner assigns the account to the brand the post was made for (Ampassador)
    await page.getByLabel("Brand for @mock_account (test)").selectOption({ label: "Ampassador" });
    await Promise.all([page.waitForResponse((r) => r.request().method() === "POST"), page.getByRole("button", { name: "Assign" }).click()]);
    await page.waitForLoadState("networkidle");
    await expect(page.getByLabel("Brand for @mock_account (test)")).toHaveValue(/[0-9a-f-]{36}/);

    // request: creates an approval, sends nothing
    const value = await page.locator("#sourceApprovalId option", { hasText: POST.slice(0, 40) }).getAttribute("value");
    await page.getByLabel("Approved post").selectOption(value!);
    await page.getByRole("button", { name: "Request scheduling" }).click();
    await expect(page).toHaveURL(/\/approvals\?id=/);
    await expect(page.getByText("Publishes at")).toBeVisible();
    await expect(page.getByText("MOCK PROVIDER")).toBeVisible();
    await expect(page.locator("pre").getByText(POST)).toBeVisible();

    // the second confirmation is required (the box is a required field carrying the payload hash)
    const confirm = page.getByRole("checkbox", { name: /Second confirmation/ });
    await expect(confirm).toHaveAttribute("required", "");
    await confirm.check();
    await page.getByRole("button", { name: "Approve and schedule" }).click();
    await expect(page.getByText("succeeded").first()).toBeVisible();

    // the calendar shows the provider's id and status
    await page.goto("/publishing");
    const item = page.locator("li[data-publication]").first();
    await expect(item.getByText("scheduled", { exact: true })).toBeVisible();
    await expect(item.getByText(/Provider post mock-post-1/)).toBeVisible();
    await expect(item.getByText(/09:30/)).toBeVisible();

    await page.getByRole("button", { name: "Sync status from provider" }).click();
    await expect(page.getByText(/Status read from the provider: 1 checked/)).toBeVisible();

    // the same post cannot be scheduled twice on the same channel
    await page.getByRole("button", { name: "Request scheduling" }).click();
    await expect(page.locator("p[role=alert]")).toBeVisible();
  });
});
