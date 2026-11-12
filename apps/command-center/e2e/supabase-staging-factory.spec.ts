import { test, expect, type Page, type Browser } from "@playwright/test";
import { createHash } from "node:crypto";

/**
 * HOSTED Content Factory acceptance on the protected Preview, with the render worker running on the owner's machine
 * (started by the runner, pinned to user A's workspace) and media in the staging Supabase Storage.
 * Synthetic users and synthetic content only. Nothing is published: the Preview has no publishing provider.
 * Runs in installed Google Chrome (Playwright's Chromium cannot decode H.264).
 */
test.use({ channel: "chrome" });
const env = process.env;
const A = { email: env.STAGING_USER_A_EMAIL ?? "", password: env.STAGING_USER_A_PASSWORD ?? "" };
const B = { email: env.STAGING_USER_B_EMAIL ?? "", password: env.STAGING_USER_B_PASSWORD ?? "" };
test.skip(
  !env.STAGING_BASE_URL || !A.email || !env.STAGING_RENDER_WORKER,
  "hosted factory run not configured: this suite has NOT been run",
);
const headers = env.STAGING_BYPASS_SECRET ? { "x-vercel-protection-bypass": env.STAGING_BYPASS_SECRET } : {};
test.use({ baseURL: env.STAGING_BASE_URL, extraHTTPHeaders: headers, actionTimeout: 60_000, navigationTimeout: 120_000 });
const t0 = Date.now();
const step = (name: string) =>
  process.stdout.write(`  [${Math.round((Date.now() - t0) / 1000)}s] ${name}
`);

async function signIn(page: Page, who: { email: string; password: string }) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Password").fill(who.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/overview/);
}
const ctx = (browser: Browser) => browser.newContext({ baseURL: env.STAGING_BASE_URL, extraHTTPHeaders: headers });

async function playAndSeek(page: Page) {
  return page.locator("video[data-render]").evaluate(async (v: HTMLVideoElement) => {
    // every wait is bounded and names its step, so a stall reports where it happened
    const within = <T>(p: Promise<T>, step: string, ms = 45_000) =>
      Promise.race([
        p,
        new Promise<never>((_, rej) =>
          setTimeout(
            () =>
              rej(
                new Error(
                  `${step} timed out (readyState ${v.readyState}, networkState ${v.networkState}, error ${v.error?.code ?? "none"})`,
                ),
              ),
            ms,
          ),
        ),
      ]);
    v.muted = true;
    if (v.readyState < 1) await within(new Promise((r) => v.addEventListener("loadedmetadata", r, { once: true })), "loadedmetadata");
    await within(v.play(), "play()");
    await new Promise((r) => setTimeout(r, 1000));
    const playedTo = v.currentTime;
    v.pause();
    const mid = v.duration / 2;
    const seeked = new Promise((r) => v.addEventListener("seeked", r, { once: true }));
    v.currentTime = mid;
    await within(seeked, "seek");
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

test("hosted: script -> lock -> worker render -> stored -> play/seek -> revise -> regenerate -> approve -> Publishing", async ({
  page,
  browser,
}) => {
  test.setTimeout(900_000);
  await signIn(page, A);
  step("signed in");

  await page.goto("/factory");
  await expect(page).toHaveURL(/\/factory\/scripts/);
  await page.getByLabel("Idea (becomes the hook)").fill("Our AI never drafts from a record that does not exist");
  await page
    .getByLabel(/^Evidence:/)
    .fill(
      "I built a check that discards AI follow-ups citing a record that does not exist. In the first week it discarded 3 drafts. The owner approves only drafts with real sources.",
    );
  await page.getByLabel("Source of the evidence").fill("Synthetic hosted check");
  await page.getByLabel("Duration (s)").selectOption("20");
  await page.getByRole("button", { name: "Assemble from my words" }).click();
  await expect(page).toHaveURL(/\/factory\/scripts\?id=/);
  await page.getByLabel("On screen (hook)").fill("3 perfect drafts. All invented.");
  await page.getByRole("button", { name: "Save and lock" }).click();
  await expect(page.getByText(/Locked: this version can no longer change/)).toBeVisible();
  step("script locked");

  await page.getByRole("link", { name: /Produce this script/ }).click();
  await expect(page.getByText(/Queued for the render worker; this host does not render/)).toBeVisible();
  await page
    .getByLabel("Voice")
    .selectOption("local_windows")
    .catch(() => undefined); // the host lists the worker's voice only if it can see it
  await page.getByRole("button", { name: "Generate video" }).click();
  await expect(page).toHaveURL(/\/factory\/production\?id=/);
  // the page refreshes itself while the worker renders and uploads
  const v1 = page.locator("video[data-render]");
  await expect(v1).toBeVisible({ timeout: 360_000 });
  step("video visible");
  const sha1 = await v1.getAttribute("data-sha256");
  expect(sha1).toMatch(/^[0-9a-f]{64}$/);
  await expect(page.getByText(/1080x1920/)).toBeVisible();

  step("before play/seek");
  const p1 = await playAndSeek(page);
  step("played and seeked");
  expect(p1.error).toBeNull();
  expect(p1).toMatchObject({ width: 1080, height: 1920 });
  expect(p1.playedTo).toBeGreaterThan(0.2);
  expect(Math.abs(p1.seekedTo - p1.mid)).toBeLessThan(0.6);
  const src = (await v1.getAttribute("src"))!;
  const ranged = await page.request.get(src, { headers: { range: "bytes=0-1023" } });
  expect(ranged.status()).toBe(206);
  expect((await ranged.body()).subarray(4, 8).toString()).toBe("ftyp");
  step("range ok");
  const whole = await page.request.get(src);
  expect(
    createHash("sha256")
      .update(await whole.body())
      .digest("hex"),
  ).toBe(sha1); // stored bytes == recorded hash

  step("whole file hash ok");
  // access: no session -> 401; another workspace -> 404
  const anon = await ctx(browser);
  expect((await anon.request.get(src)).status()).toBe(401);
  await anon.close();
  if (B.email) {
    const other = await ctx(browser);
    const op = await other.newPage();
    await signIn(op, B);
    expect((await op.request.get(src)).status()).toBe(404);
    await other.close();
  }

  step("access checks ok");
  // revise one scene, regenerate through the worker
  await page.getByLabel("Scene", { exact: true }).selectOption("s2"); // the 20 s script has hook, s1, s2, cta
  await page.getByLabel(/New on-screen text/).fill("Only real sources pass");
  await page.getByRole("button", { name: "Revise and regenerate" }).click();
  await expect(page.locator('[data-render-version="2"]')).toBeVisible();
  await expect(page.locator("video[data-render]")).not.toHaveAttribute("data-sha256", sha1!, { timeout: 360_000 });
  step("second render visible");
  const sha2 = await page.locator("video[data-render]").getAttribute("data-sha256");
  expect(sha2).toMatch(/^[0-9a-f]{64}$/);
  expect((await playAndSeek(page)).error).toBeNull();
  await expect(page.locator('[data-render-version="1"]')).toBeVisible();

  await page.getByRole("button", { name: "Request final approval" }).click();
  await expect(page).toHaveURL(/\/approvals\?id=/);
  await expect(page.getByText(sha2!)).toBeVisible();
  await page.getByRole("button", { name: "Approve final video" }).click();
  await expect(page.getByText("succeeded").first()).toBeVisible();

  step("approved");
  await page.goto("/publishing");
  const card = page.locator("[data-approved-video]");
  await expect(card).toHaveCount(1);
  await expect(card.getByText(sha2!.slice(0, 12))).toBeVisible();
  await expect(card.getByText(/Connect a publishing provider/)).toBeVisible(); // no provider on the Preview: nothing can be scheduled
});
