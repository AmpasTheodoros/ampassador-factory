import { test, expect, type Page } from "@playwright/test";

/**
 * Content Intelligence acceptance WITHOUT provider credentials (the e2e runtime has no Apify token and no model):
 * configure a market -> own evidence -> manual import of market posts and customer questions -> clusters ->
 * opportunities (assembled, no AI) -> edit a hook -> weekly plan -> Create Script -> the draft keeps its research
 * sources -> lock -> the existing Production workflow renders it. The page must say plainly that no live provider ran.
 * Fixture rows are TEST DATA (example.test hosts), not market observations.
 */
const OWNER = { email: "owner@example.test", password: "owner-password-1" };
async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/overview/);
}
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const ITEMS = [
  "platform,url,author,caption,published_at,views,likes,comments,followers,duration_sec",
  `tiktok,https://www.tiktok.com/@ops.example.test/video/1,ops.example.test,"How we cut invoice chasing from 3 hours to 20 minutes. Comment AUTO",${day(3)},5200,310,22,12000,24`,
  `tiktok,https://www.tiktok.com/@ops.example.test/video/2,ops.example.test,3 mistakes firms make with AI automation,${day(5)},4100,120,9,12000,31`,
  `instagram,https://www.instagram.com/p/EXAMPLETEST3/,studio.example.test,Why does nobody automate invoicing?,${day(6)},,,14,,`,
  `instagram,https://www.instagram.com/p/EXAMPLETEST3/,studio.example.test,Why does nobody automate invoicing?,${day(6)},,,14,,`,
].join("\n");
const QUESTIONS = [
  `How much does an AI assistant cost per month? | https://forum.example.test/t/101 | ${day(4)}`,
  `What would it cost per month for a small team? | https://forum.example.test/t/102 | ${day(8)}`,
  `What is the monthly price of an assistant like this? | https://forum.example.test/t/103 | ${day(9)}`,
  `Is my client data safe with these AI tools? | https://forum.example.test/t/104 | ${day(2)}`,
  `What about GDPR and privacy of customer data with AI tools? | https://forum.example.test/t/105 | ${day(2)}`,
].join("\n");

test.describe.serial("Content Intelligence (manual import, no provider credentials)", () => {
  test("configure -> import -> cluster -> opportunities -> plan -> script with sources -> lock -> render", async ({ page }) => {
    test.setTimeout(360_000);
    await page.waitForTimeout(61_000); // earlier suites spend the per-minute request allowance
    await login(page);

    // 1. configuration (empty state first)
    await page.goto("/factory/research");
    await page.getByLabel("Market / industry").fill("AI implementation for small professional firms");
    await page.getByLabel("Target audience").fill("owners of 5-20 person firms");
    await page.getByLabel("Topics (1-8, comma separated)").fill("AI automation, invoicing");
    await page.getByLabel("Keywords / hashtags").fill("ai agents");
    await page.getByRole("button", { name: "Save configuration" }).click();
    await expect(page.getByText("Configuration saved.")).toBeVisible();
    await expect(page.getByText(/permitted use NOT confirmed/)).toBeVisible();
    // truthful source status: no token here, so live research is off and says so
    await expect(page.getByText(/Live research is off: No Apify token is configured/)).toBeVisible();
    await expect(page.getByText("No runs yet. Nothing has been collected for this configuration.")).toBeVisible();
    await expect(page.getByText(/No market content collected yet/)).toBeVisible();

    // own evidence, approved
    await page.getByLabel("What you built, measured or learned (title)").fill("Invoice follow-up assistant");
    await page
      .getByLabel(/The facts/)
      .fill(
        "We built an assistant that drafts invoice follow-ups for a 9 person accounting firm. It costs the client 40 euros a month in model usage. Client data stays in their own mailbox.",
      );
    await page.getByLabel("Source of the evidence").fill("Client project notes, October 2026");
    await page.getByRole("button", { name: "Add evidence" }).click();
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByText("1 approved")).toBeVisible();

    // 2. manual imports: recorded as manual, no provider, de-duplicated
    await page.locator("#itemsText").fill(ITEMS);
    await page.getByLabel("Import label").fill("hand export (test data)");
    await page.getByRole("button", { name: "Import content" }).click();
    await expect(page.getByText("Import finished. See the run below.")).toBeVisible();
    await expect(page.getByText("4 / 3 / 1 / 0")).toBeVisible();
    await expect(page.getByText("no provider called").first()).toBeVisible();
    await page.locator("#questionsText").fill(QUESTIONS);
    await page.getByLabel("Questions label").fill("forum threads (test data)");
    await page.getByRole("button", { name: "Import questions" }).click();
    await expect(page.getByText("Import finished. See the run below.")).toBeVisible();

    // 3. market findings: missing metrics are "unknown", performance is relative, never "viral"
    await expect(page.getByText("3 observed posts")).toBeVisible();
    await expect(page.getByRole("cell", { name: "unknown" }).first()).toBeVisible();
    await expect(page.locator("table").getByText(/viral/i)).toHaveCount(0);

    // 4. clusters
    await page.getByRole("button", { name: "Group (no AI)" }).click();
    await expect(page.getByText("Questions regrouped.")).toBeVisible();
    await expect(page.getByText("3 of 5 in sample")).toBeVisible();
    await expect(page.getByText(/A sample, not a measure of the whole market/).first()).toBeVisible();

    // 5. opportunities (assembled, no AI: labelled so)
    await page.getByRole("button", { name: "Assemble without AI" }).click();
    await expect(page.getByText("Opportunities generated.")).toBeVisible();
    await expect(page.getByText("assembled, no AI").first()).toBeVisible();
    await expect(page.getByText(/Absolute views are not a ranking factor/)).toBeVisible();
    const first = page.locator("article").first();
    await first.getByRole("link", { name: "Edit" }).click();
    await page.locator("article").first().getByLabel("Hook (max 12 words)").fill("What our AI assistant really costs per month");
    await page.locator("article").first().getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Opportunity updated.")).toBeVisible();
    await expect(page.getByText("“What our AI assistant really costs per month”").first()).toBeVisible();
    await page
      .locator("article")
      .filter({ hasText: "What our AI assistant really costs per month" })
      .getByRole("button", { name: "Add to weekly plan" })
      .click();
    await expect(page.getByText("Weekly plan updated.")).toBeVisible();

    // 6-7. weekly plan -> Create Script (assembled from the evidence; no AI in this runtime)
    const plan = page.locator("#plan");
    await expect(plan.getByText("Hook: “What our AI assistant really costs per month”")).toBeVisible();
    await plan.getByRole("button", { name: "Create Script" }).click();
    await expect(page).toHaveURL(/\/factory\/scripts\?id=/);
    await expect(page.getByText(/From a research opportunity/)).toBeVisible();
    await expect(page.getByText(/40 euros a month/).first()).toBeVisible();
    await expect(page.getByRole("link", { name: /https:\/\/forum\.example\.test\/t\/10\d/ }).first()).toBeVisible();
    await expect(page.getByLabel("Spoken (hook)")).toHaveValue(/What our AI assistant really costs per month/);

    // the script is a normal Script Studio draft: lock it and produce it with the existing workflow
    await page.getByRole("button", { name: "Save and lock" }).click();
    await expect(page.getByText(/Locked: this version can no longer change/)).toBeVisible();
    await expect(page.getByText(/From a research opportunity/)).toBeVisible();
    await page.getByRole("link", { name: /Produce this script/ }).click();
    await expect(page.getByLabel("Style")).toHaveValue("t:basic_motion");
    await page.getByRole("button", { name: "Generate video" }).click();
    await expect(page).toHaveURL(/\/factory\/production\?id=/, { timeout: 240_000 });
    await expect(page.locator("video[data-render]")).toHaveAttribute("data-sha256", /^[0-9a-f]{64}$/, { timeout: 240_000 });

    // back in research: the opportunity is scripted and links to its script
    await page.goto("/factory/research");
    await expect(page.locator("#plan").getByRole("link", { name: "Open script" })).toBeVisible();
  });
});
