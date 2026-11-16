import { test, expect, type Page } from "@playwright/test";

/**
 * Content Factory acceptance: original script -> edit -> lock -> Basic Motion -> REAL 9:16 MP4 (local ffmpeg render
 * runner) -> play and seek in the browser -> revise one scene -> regenerate (file changes) -> approve the exact file
 * -> the video is offered in Publishing. Runs in installed Google Chrome: Playwright's Chromium cannot decode H.264.
 */
test.use({ channel: "chrome" });

// runs last (file order) on the second account: flow.spec counts the first account's jobs and checks the second account is empty
const OWNER = { email: "other@example.test", password: "other-password-2" };
async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/overview/);
}

/** Plays, then seeks to the middle; returns what the real <video> element reports. */
async function playAndSeek(page: Page, sel: string) {
  return page.locator(sel).evaluate(async (v: HTMLVideoElement) => {
    v.muted = true;
    if (v.readyState < 1) await new Promise((r) => v.addEventListener("loadedmetadata", r, { once: true }));
    await v.play();
    await new Promise((r) => setTimeout(r, 800));
    const playedTo = v.currentTime;
    v.pause();
    const mid = v.duration / 2;
    v.currentTime = mid;
    await new Promise((r) => v.addEventListener("seeked", r, { once: true }));
    return {
      duration: v.duration,
      playedTo,
      seekedTo: v.currentTime,
      mid,
      width: v.videoWidth,
      height: v.videoHeight,
      error: v.error?.code ?? null,
    };
  });
}

test.describe.serial("Content Factory (real render)", () => {
  test("script -> lock -> render -> play/seek -> revise -> regenerate -> approve -> Publishing -> provider copy", async ({
    page,
    playwright,
  }) => {
    test.setTimeout(420_000);
    await page.waitForTimeout(61_000); // earlier suites spend the per-minute request allowance
    await login(page);

    // 1-3: open the studio, create an original script from evidence
    await page.goto("/factory");
    await expect(page).toHaveURL(/\/factory\/scripts/);
    await page.getByLabel("Idea (becomes the hook)").fill("Our AI never drafts from a record that does not exist");
    await page
      .getByLabel(/^Evidence:/)
      .fill(
        "I built a check that discards AI follow-ups citing a record that does not exist. In the first week it discarded 3 drafts. The owner approves only drafts with real sources.",
      );
    await page.getByLabel("Source of the evidence").fill("Company OS R2.1 project notes");
    await page.getByLabel("Duration (s)").selectOption("30");
    await page.getByRole("button", { name: "Assemble from my words" }).click();
    await expect(page).toHaveURL(/\/factory\/scripts\?id=/);
    await expect(page.getByText("assembled from your words (no AI)").first()).toBeVisible();

    // 4-5: edit the hook and one scene, then lock
    await page.getByLabel("Spoken (hook)").fill("Three AI drafts looked perfect. All three were invented.");
    await page.getByLabel("On screen (hook)").fill("3 perfect drafts. All invented.");
    await page.getByLabel("On screen (s2)").fill("3 invented drafts caught");
    await page.getByRole("button", { name: "Save and lock" }).click();
    await expect(page.getByText(/Locked: this version can no longer change/)).toBeVisible();
    await expect(page.getByText("edited by you").first()).toBeVisible();

    // 6-7: Basic Motion -> real render
    await page.getByRole("link", { name: /Produce this script/ }).click();
    await expect(page.getByLabel("Style")).toHaveValue("t:basic_motion");
    await expect(page.locator('#style option[value="t:presenter"]')).toBeDisabled(); // unavailable styles are never substituted
    await page.getByRole("button", { name: "Generate video" }).click();
    await expect(page).toHaveURL(/\/factory\/production\?id=/, { timeout: 240_000 });
    const v1 = page.locator("video[data-render]");
    await expect(v1).toBeVisible({ timeout: 10_000 });
    const sha1 = await v1.getAttribute("data-sha256");
    expect(sha1).toMatch(/^[0-9a-f]{64}$/);
    await expect(page.getByText(/1080x1920/)).toBeVisible();

    // 8-9: play it, seek to the middle
    const p1 = await playAndSeek(page, "video[data-render]");
    expect(p1.error).toBeNull();
    expect(p1).toMatchObject({ width: 1080, height: 1920 });
    expect(p1.duration).toBeGreaterThan(10);
    expect(p1.playedTo).toBeGreaterThan(0.2);
    expect(Math.abs(p1.seekedTo - p1.mid)).toBeLessThan(0.6);
    // byte ranges work (seeking support) and the hash header matches the page
    const src = await v1.getAttribute("src");
    const ranged = await page.request.get(src!, { headers: { range: "bytes=0-1023" } });
    expect(ranged.status()).toBe(206);
    expect(ranged.headers()["x-content-sha256"]).toBe(sha1);
    expect((await ranged.body()).subarray(4, 8).toString()).toBe("ftyp");

    // 10-12: revise one scene and regenerate; the file changes and v1 is kept
    await page.getByLabel("Scene", { exact: true }).selectOption("s3");
    await page.getByLabel(/New on-screen text/).fill("Only real sources pass");
    await page.getByRole("button", { name: "Revise and regenerate" }).click();
    await expect(page.locator('[data-render-version="2"]')).toBeVisible({ timeout: 240_000 });
    const sha2 = await page.locator("video[data-render]").getAttribute("data-sha256");
    expect(sha2).toMatch(/^[0-9a-f]{64}$/);
    expect(sha2).not.toBe(sha1);
    await expect(page.locator('[data-render-version="1"]')).toBeVisible();
    const p2 = await playAndSeek(page, "video[data-render]");
    expect(p2.error).toBeNull();

    // 13: approve the final (current) version
    await page.getByRole("button", { name: "Request final approval" }).click();
    await expect(page).toHaveURL(/\/approvals\?id=/);
    await expect(page.locator("video").first()).toBeVisible();
    await expect(page.getByText(sha2!)).toBeVisible();
    await page.getByRole("button", { name: "Approve final video" }).click();
    await expect(page.getByText("succeeded").first()).toBeVisible();

    // 14: the approved file is offered in Publishing, ready for channel selection; nothing is scheduled
    await page.goto("/publishing");
    const card = page.locator("[data-approved-video]");
    await expect(card).toHaveCount(1);
    await expect(card.getByText(sha2!.slice(0, 12))).toBeVisible();

    // the private render is never served without a session, nor to another workspace
    const renderId = await card.getAttribute("data-approved-video");
    const anon = await playwright.request.newContext({ baseURL: page.url().replace(/\/publishing.*$/, "") });
    expect((await anon.get(`/api/factory/media/${renderId}`)).status()).toBe(401);
    const otherCtx = await playwright.chromium.launch().then((b) => b.newContext({ baseURL: page.url().replace(/\/publishing.*$/, "") }));
    const otherPage = await otherCtx.newPage();
    await otherPage.goto("/login");
    await otherPage.getByLabel("Email").fill("owner@example.test");
    await otherPage.getByLabel("Password").fill("owner-password-1");
    await otherPage.getByRole("button", { name: "Sign in" }).click();
    await expect(otherPage).toHaveURL(/\/overview/);
    expect((await otherPage.request.get(`/api/factory/media/${renderId}`)).status()).toBe(404); // another workspace: not found
    await otherCtx.close();

    // 15: schedule the approved video (mock provider): request -> second confirmation -> provider fetches the public copy
    // the steps below are dense server actions; start them in a fresh per-minute request window (60 mutating requests per user)
    await page.waitForTimeout(61_000);
    await page.getByRole("button", { name: "Read channels from the provider" }).click();
    await expect(page.getByText("@mock_account (test)").first()).toBeVisible();
    // every account is assigned to the brand the video was made for (Ampassador) before anything can be scheduled to it
    const brandSelects = page.locator('select[id^="cb-"]');
    for (let i = 0; i < (await brandSelects.count()); i++) {
      await brandSelects.nth(i).selectOption({ label: "Ampassador" });
      await Promise.all([
        page.waitForResponse((r) => r.request().method() === "POST"),
        page.locator("form", { has: brandSelects.nth(i) }).getByRole("button", { name: "Assign" }).click(),
      ]);
      await page.waitForLoadState("networkidle");
      await expect(brandSelects.nth(i)).toHaveValue(/[0-9a-f-]{36}/);
    }
    await card.getByLabel("Caption").fill("Three AI drafts looked perfect. All three were invented.");
    await card.getByRole("button", { name: "Request video scheduling" }).click();
    await expect(page).toHaveURL(/\/approvals\?id=/);
    await expect(page.getByText("Video (exact approved file)")).toBeVisible();
    await expect(page.getByText(sha2!).first()).toBeVisible();
    await page.getByRole("checkbox", { name: /Second confirmation/ }).check();
    await page.getByRole("button", { name: "Approve and schedule" }).click();
    await expect(page.getByText("succeeded").first()).toBeVisible();

    await page.goto("/publishing");
    const item = page.locator("li[data-publication]").first();
    await expect(item.getByText("scheduled", { exact: true })).toBeVisible();
    await expect(item.getByText(`video ${sha2!.slice(0, 12)}`)).toBeVisible();
    const assetUrl = await item.locator("[data-asset-url]").getAttribute("href");
    expect(assetUrl).toMatch(/\/api\/public-media\/[0-9a-f]{32}\/[0-9a-f]{16}\.mp4$/);
    // reachable WITHOUT signing in, and byte-identical to the approved file
    const pub = await anon.get(assetUrl!);
    expect(pub.status()).toBe(200);
    const { createHash } = await import("node:crypto");
    expect(
      createHash("sha256")
        .update(await pub.body())
        .digest("hex"),
    ).toBe(sha2);
    // revoke: the public copy stops working
    await item.getByRole("button", { name: "revoke" }).click();
    await expect(page.locator('[data-asset-status="revoked"]')).toBeVisible();
    expect((await anon.get(assetUrl!)).status()).toBe(404);
    await anon.dispose();
  });
});
