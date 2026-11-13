import { test, expect, type Page } from "@playwright/test";

/**
 * Cinematic 3D acceptance, in installed Google Chrome (Playwright's Chromium cannot decode H.264): locked script ->
 * Cinematic 3D Explainer -> fast preview (REAL GPU render through the local render runner) -> edit the storyboard ->
 * stills at chosen timestamps -> approve the visual direction of the preview -> revise one shot as the FINAL cinematic
 * render -> play and seek the 9:16 MP4 -> approve the exact file -> it is offered in Publishing. Nothing is published.
 *
 * Runs after studio.spec (file order) on the second account; it adds one approved video there and checks it by hash.
 */
test.use({ channel: "chrome" });

const OWNER = { email: "other@example.test", password: "other-password-2" };
async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/overview/);
}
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

test.describe.serial("Cinematic 3D (real GPU render)", () => {
  test("preview -> storyboard -> stills -> direction -> revise one shot as final -> play/seek -> approve -> Publishing", async ({
    page,
  }) => {
    test.setTimeout(1_500_000);
    await page.waitForTimeout(61_000); // earlier suites spend the per-minute request allowance
    await login(page);

    // a short original script, locked
    await page.goto("/factory/scripts");
    await page.getByLabel("Idea (becomes the hook)").fill("From request to done, with a person in charge");
    await page
      .getByLabel(/^Evidence:/)
      .fill(
        "Requests arrive every day and wait in a shared inbox. An assistant reads each one and checks it against the rules. A person approves each reply before it goes out.",
      );
    await page.getByLabel("Source of the evidence").fill("Workflow description (no results claimed)");
    await page.getByLabel("Duration (s)").selectOption("20");
    await page.getByRole("button", { name: "Assemble from my words" }).click();
    await expect(page).toHaveURL(/\/factory\/scripts\?id=/);
    await page.getByRole("button", { name: "Save and lock" }).click();
    await expect(page.getByText(/Locked: this version can no longer change/)).toBeVisible();

    // choose Cinematic 3D Explainer: the first render is a fast preview
    await page.getByRole("link", { name: /Produce this script/ }).click();
    await expect(page.locator('#style option[value="t:cinematic_3d"]')).toBeEnabled();
    await page.getByLabel("Style").selectOption("t:cinematic_3d");
    await page.getByRole("button", { name: "Generate video" }).click();
    await expect(page).toHaveURL(/\/factory\/production\?id=/, { timeout: 600_000 });
    await expect(page.locator("video[data-render]")).toBeVisible({ timeout: 600_000 });
    await expect(page.locator('[data-cinematic-meta="preview"]')).toBeVisible();
    await expect(page.locator("[data-final-only]")).toBeVisible(); // a preview cannot be approved for publishing
    await expect(page.locator("[data-render-final]")).toBeDisabled(); // no final before the direction is approved
    const pv = await playAndSeek(page, "video[data-render]");
    expect(pv).toMatchObject({ width: 1080, height: 1920, error: null });

    // edit the storyboard and render stills at chosen timestamps (v2)
    await page.getByLabel("Camera of s1").selectOption("orbit");
    await page.getByLabel(/Still timestamps/).fill("1.5, 5");
    await page.getByRole("button", { name: /Render stills/ }).click();
    await expect(page.locator('[data-render-version="2"]')).toBeVisible({ timeout: 600_000 });
    await expect(page.locator('[data-cinematic-meta="stills"]')).toContainText("stills at 1.5s, 5s", { timeout: 600_000 });

    // approve the visual direction of the preview (v1)
    await page.locator('[data-render-version="1"] a').click();
    await page.locator("[data-approve-direction]").click();
    await expect(page.getByText("Visual direction approved. The final cinematic render is unlocked.")).toBeVisible();
    await expect(page.locator("[data-render-final]")).toBeEnabled();

    // revise ONE shot and render it as the final cinematic version (v3)
    await page.getByText("Revise one shot and render a new version").click();
    await page.getByLabel("Shot", { exact: true }).selectOption("s2");
    await page.getByLabel("New camera move").selectOption("hero_low");
    await page.getByLabel("Quality", { exact: true }).selectOption("final");
    await page.getByRole("button", { name: "Revise shot and render" }).click();
    await expect(page.locator('[data-render-version="3"]')).toBeVisible({ timeout: 1_200_000 });
    await expect(page.locator('[data-cinematic-meta="final"]')).toBeVisible({ timeout: 1_200_000 });
    await expect(page.locator('[data-shot="s2"] select').nth(1)).toHaveValue("hero_low");
    const v = page.locator("video[data-render]");
    const sha = await v.getAttribute("data-sha256");
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
    const p = await playAndSeek(page, "video[data-render]");
    expect(p.error).toBeNull();
    expect(p).toMatchObject({ width: 1080, height: 1920 });
    expect(p.playedTo).toBeGreaterThan(0.2);
    expect(Math.abs(p.seekedTo - p.mid)).toBeLessThan(0.6);
    const ranged = await page.request.get((await v.getAttribute("src"))!, { headers: { range: "bytes=0-1023" } });
    expect(ranged.status()).toBe(206);
    expect(ranged.headers()["x-content-sha256"]).toBe(sha);
    await expect(page.locator('[data-render-version="1"]')).toBeVisible(); // earlier versions are kept

    // approve the exact final file -> Publishing offers it
    await page.getByRole("button", { name: "Request final approval" }).click();
    await expect(page).toHaveURL(/\/approvals\?id=/);
    await expect(page.getByText(sha!)).toBeVisible();
    await page.getByRole("button", { name: "Approve final video" }).click();
    await expect(page.getByText("succeeded").first()).toBeVisible();
    await page.goto("/publishing");
    await expect(page.locator("[data-approved-video]").filter({ hasText: sha!.slice(0, 12) })).toHaveCount(1);
  });
});
