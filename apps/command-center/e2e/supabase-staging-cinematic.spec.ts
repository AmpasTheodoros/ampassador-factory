import { test, expect, type Page, type Browser } from "@playwright/test";
import { createHash } from "node:crypto";

/**
 * HOSTED Cinematic 3D acceptance on the protected Preview, with the render worker running on the owner's machine
 * (started by e2e/run-staging-cinematic.mts, pinned to user A's workspace) and media in the staging Supabase Storage.
 * Synthetic users and synthetic content only. Nothing is published: the Preview has no publishing provider.
 * Runs in installed Google Chrome (Playwright's Chromium cannot decode H.264).
 */
test.use({ channel: "chrome" });
const env = process.env;
const A = { email: env.STAGING_USER_A_EMAIL ?? "", password: env.STAGING_USER_A_PASSWORD ?? "" };
const B = { email: env.STAGING_USER_B_EMAIL ?? "", password: env.STAGING_USER_B_PASSWORD ?? "" };
test.skip(
  !env.STAGING_BASE_URL || !A.email || !env.STAGING_RENDER_WORKER,
  "hosted cinematic run not configured: this suite has NOT been run",
);
const headers = env.STAGING_BYPASS_SECRET ? { "x-vercel-protection-bypass": env.STAGING_BYPASS_SECRET } : {};
test.use({ baseURL: env.STAGING_BASE_URL, extraHTTPHeaders: headers, actionTimeout: 60_000, navigationTimeout: 120_000 });
const t0 = Date.now();
const step = (name: string) => process.stdout.write(`  [${Math.round((Date.now() - t0) / 1000)}s] ${name}\n`);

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
    const within = <T>(p: Promise<T>, what: string, ms = 60_000) =>
      Promise.race([
        p,
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`${what} timed out (readyState ${v.readyState})`)), ms)),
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
/** waits for a render version to finish on the worker, refreshing the page (the hosted page does not render itself) */
async function waitForVersion(page: Page, version: number, quality: string, minutes: number) {
  const until = Date.now() + minutes * 60_000;
  while (Date.now() < until) {
    await page.reload();
    if (
      (await page.locator(`[data-render-version="${version}"]`).count()) &&
      (await page.locator(`[data-cinematic-meta="${quality}"]`).count())
    )
      return;
    const failed = page.locator(`[data-render-version="${version}"]`).getByText("failed");
    if (await failed.count()) throw new Error(`render v${version} failed: ${await page.locator("p.c-bad").first().textContent()}`);
    await page.waitForTimeout(10_000);
  }
  throw new Error(`render v${version} (${quality}) did not finish in ${minutes} min`);
}

test("hosted: worker advertises Cinematic 3D -> preview -> stills -> direction -> final -> play/seek -> approve -> Publishing", async ({
  page,
  browser,
}) => {
  test.setTimeout(45 * 60_000);
  await signIn(page, A);
  step("signed in as A");

  // the worker's capability reaches the Studio
  await page.goto("/factory/production");
  await expect(page.locator('[data-render-health="ready"], [data-render-health="busy"]')).toBeVisible();
  await expect(page.getByText(/Can render:.*Cinematic 3D/)).toBeVisible();
  step("Studio shows a worker that can render Cinematic 3D");

  await page.goto("/factory/scripts");
  await page.getByLabel("Idea (becomes the hook)").fill("From request to done, with a person in charge");
  await page
    .getByLabel(/^Evidence:/)
    .fill(
      "Requests arrive every day and wait in a shared inbox. An assistant reads each one and checks it against the rules. A person approves each reply before it goes out.",
    );
  await page.getByLabel("Source of the evidence").fill("Workflow description (synthetic staging content, no results claimed)");
  await page.getByLabel("Duration (s)").selectOption("20");
  await page.getByRole("button", { name: "Assemble from my words" }).click();
  await expect(page).toHaveURL(/\/factory\/scripts\?id=/);
  await page.getByRole("button", { name: "Save and lock" }).click();
  await expect(page.getByText(/Locked: this version can no longer change/)).toBeVisible();
  step("script locked");

  await page.getByRole("link", { name: /Produce this script/ }).click();
  await expect(page.locator('#style option[value="t:cinematic_3d"]')).toBeEnabled();
  await page.getByLabel("Style").selectOption("t:cinematic_3d");
  await page.getByRole("button", { name: /Generate video|Queue video/ }).click();
  await expect(page).toHaveURL(/\/factory\/production\?id=/);
  const projectUrl = page.url().replace(/&.*$/, "");
  await waitForVersion(page, 1, "preview", 10);
  await expect(page.locator("[data-final-only]")).toBeVisible();
  step("preview rendered by the worker");

  await page.getByLabel("Camera of s1").selectOption("orbit");
  await page.getByLabel(/Still timestamps/).fill("1.5, 5");
  await page.getByRole("button", { name: /Render stills/ }).click();
  await waitForVersion(page, 2, "stills", 8);
  await expect(page.locator('[data-cinematic-meta="stills"]')).toContainText("stills at 1.5s, 5s");
  step("stills rendered");

  await page.goto(projectUrl);
  await page.locator('[data-render-version="1"] a').click();
  await page.locator("[data-approve-direction]").click();
  await expect(page.locator("[data-render-final]")).toBeEnabled();
  step("visual direction approved");

  await page.getByText("Revise one shot and render a new version").click();
  await page.getByLabel("Shot", { exact: true }).selectOption("s2");
  await page.getByLabel("New camera move").selectOption("hero_low");
  await page.getByLabel("Quality", { exact: true }).selectOption("final");
  await page.getByRole("button", { name: "Revise shot and render" }).click();
  await waitForVersion(page, 3, "final", 25);
  step("final cinematic render uploaded");

  const v = page.locator("video[data-render]");
  const sha = (await v.getAttribute("data-sha256"))!;
  expect(sha).toMatch(/^[0-9a-f]{64}$/);
  const p = await playAndSeek(page);
  expect(p.error).toBeNull();
  expect(p).toMatchObject({ width: 1080, height: 1920 });
  expect(p.playedTo).toBeGreaterThan(0.2);
  expect(Math.abs(p.seekedTo - p.mid)).toBeLessThan(0.6);
  const src = (await v.getAttribute("src"))!;
  const ranged = await page.request.get(src, { headers: { range: "bytes=0-1023" } });
  expect(ranged.status()).toBe(206);
  expect(ranged.headers()["x-content-sha256"]).toBe(sha);
  const full = await page.request.get(src);
  expect(full.status()).toBe(200);
  const body = await full.body();
  expect(createHash("sha256").update(body).digest("hex")).toBe(sha); // stored bytes = recorded hash
  step(`played and seeked; ${(body.length / 1e6).toFixed(2)} MB, stored bytes match sha-256`);

  // private: no session -> 401; another workspace -> 404
  const anon = await browser.newContext({ baseURL: env.STAGING_BASE_URL, extraHTTPHeaders: headers });
  expect((await anon.request.get(src)).status()).toBe(401);
  await anon.close();
  const other = await ctx(browser);
  const ob = await other.newPage();
  await signIn(ob, B);
  expect((await ob.request.get(src)).status()).toBe(404);
  await other.close();
  step("anonymous 401, other workspace 404");

  await page.getByRole("button", { name: "Request final approval" }).click();
  await expect(page).toHaveURL(/\/approvals\?id=/);
  await expect(page.getByText(sha)).toBeVisible();
  await page.getByRole("button", { name: "Approve final video" }).click();
  await expect(page.getByText("succeeded").first()).toBeVisible();
  await page.goto("/publishing");
  await expect(page.locator("[data-approved-video]").filter({ hasText: sha.slice(0, 12) })).toHaveCount(1);
  step("approved exact file is in Publishing (nothing scheduled)");
  process.stdout.write(`  RESULT sha256=${sha} bytes=${body.length}\n`);
});
