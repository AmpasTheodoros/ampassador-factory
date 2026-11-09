import { test, expect, type Page } from "@playwright/test";

/** Synthetic NetworkRadar data and a model labelled as fake: this proves the workflow, not the live services. */
const OWNER = { email: "owner@example.test", password: "owner-password-1" };
const OTHER = { email: "other@example.test", password: "other-password-2" };

async function login(page: Page, who: typeof OWNER) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Password").fill(who.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/overview/);
}

test.describe.serial("Network intelligence workflow", () => {
  test("priorities flag what must be reconfirmed and never invent history", async ({ page }) => {
    await login(page, OWNER);
    await page.goto("/network");
    await expect(page.getByText("Synthetic test data, not your network.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Send Elena the workshop outline" })).toBeVisible();
    await expect(page.getByText("Reconfirm before acting").first()).toBeVisible();
    await expect(page.getByText(/days ago/).first()).toBeVisible();
    await expect(page.getByText(/could not be matched to exactly one/)).toBeVisible();
  });

  test("workspace separates records from interpretation, and generation needs the reconfirmation", async ({ page }) => {
    await login(page, OWNER);
    await page.goto("/network/fixture-elena");
    await expect(page.getByText("No reason or goal is recorded in NetworkRadar. None has been invented here.")).toBeVisible();
    await expect(page.getByText("NetworkRadar interpretation")).toBeVisible();
    await expect(page.getByRole("checkbox")).toBeVisible();
  });

  test("generate, review provenance, edit, approve: text is released and nothing is sent", async ({ page }) => {
    test.setTimeout(180_000);
    await page.waitForTimeout(61_000); // the earlier suite spends this account's per-minute request allowance
    await login(page, OWNER);
    await page.goto("/network/fixture-elena");
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Generate follow-up" }).click();
    await expect(page).toHaveURL(/\/approvals\?id=/);
    await expect(page.locator("pre").getByText(/this is fixture text from the test model/)).toBeVisible();
    await expect(page.getByText(/test-fake-model \(not a real model\)/).first()).toBeVisible();
    await expect(page.getByText(/held \$/)).toBeVisible();
    await expect(page.getByText(/Model's own confidence: 40%/)).toBeVisible();
    await expect(page.getByText("Supporting relationship facts")).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy", exact: true })).toBeVisible();

    const first = new URL(page.url()).searchParams.get("id");
    await page.getByLabel(/Edit the message/).fill("Hi Elena, these are my own words about the outline.");
    await page.getByRole("button", { name: "Save edit" }).click();
    await expect(page).not.toHaveURL(new RegExp(first!));
    await expect(page.getByText(/edited by you/)).toBeVisible();

    await page.getByRole("button", { name: /Approve for copying/ }).click();
    await expect(page.getByText(/Nothing was sent or published: copy the text and use it yourself/)).toBeVisible();
  });

  test("another tenant is refused before any relationship data is read", async ({ page }) => {
    await login(page, OTHER);
    await page.goto("/network");
    await expect(page.getByText("NetworkRadar is connected to a different workspace.")).toBeVisible();
    await expect(page.getByText("Elena")).toHaveCount(0);
    await page.goto("/network/fixture-elena");
    await expect(page.getByText("Elena")).toHaveCount(0);
  });
});
