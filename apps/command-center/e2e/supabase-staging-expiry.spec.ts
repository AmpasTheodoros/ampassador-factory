import { test, expect, type Browser, type Cookie } from "@playwright/test";

/**
 * Genuine session expiry on the live STAGING project. Nothing is mocked or back-dated: the test signs in, then waits until the Auth server's own
 * access token has really expired. Takes as long as the project's JWT lifetime (one hour by default). Started by `e2e:staging:live --expiry`.
 */
const env = process.env;
const who = { email: env.STAGING_EXPIRY_EMAIL ?? "", password: env.STAGING_EXPIRY_PASSWORD ?? "" };
const configured = Boolean(env.STAGING_BASE_URL && env.STAGING_SUPABASE_URL && env.STAGING_PUBLISHABLE_KEY && who.email && who.password);
test.skip(!configured, "Supabase staging is not configured: this suite has NOT been run");
test.use({ baseURL: env.STAGING_BASE_URL });

const AUTH_COOKIE = /^sb-.+-auth-token(\.\d+)?$/;
const CHUNK = 3180;
type Session = { access_token: string; refresh_token: string; expires_at: number };

function readSession(cookies: Cookie[]): Session {
  const parts = cookies
    .filter((c) => AUTH_COOKIE.test(c.name))
    .sort((a, b) => Number(a.name.split(".").at(-1)) - Number(b.name.split(".").at(-1)));
  const raw = parts.map((c) => c.value).join("");
  return JSON.parse(raw.startsWith("base64-") ? Buffer.from(raw.slice(7), "base64url").toString() : raw) as Session;
}

/** The same genuine, signed access token, with a refresh token the Auth server will never accept. */
function withoutUsableRefresh(cookies: Cookie[]): Cookie[] {
  const auth = cookies.filter((c) => AUTH_COOKIE.test(c.name));
  const name = auth[0]!.name.replace(/\.\d+$/, "");
  const value = `base64-${Buffer.from(JSON.stringify({ ...readSession(cookies), refresh_token: "invalid000000" })).toString("base64url")}`;
  const chunks = value.match(new RegExp(`.{1,${CHUNK}}`, "g"))!;
  const rebuilt = chunks.map((v, i) => ({ ...auth[0]!, name: chunks.length > 1 ? `${name}.${i}` : name, value: v }));
  return [...cookies.filter((c) => !AUTH_COOKIE.test(c.name)), ...rebuilt];
}

async function access(browser: Browser, cookies: Cookie[]) {
  const ctx = await browser.newContext({ baseURL: env.STAGING_BASE_URL });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  await page.goto("/overview");
  const signedIn = /\/overview/.test(page.url());
  const api = (await page.request.get("/api/approvals/00000000-0000-4000-8000-000000000000/eml", { maxRedirects: 0 })).status();
  const after = await ctx.cookies();
  await ctx.close();
  return { signedIn, api, after };
}

test("an expired session is refused; only a valid refresh token can renew it", async ({ browser }) => {
  test.setTimeout(2 * 60 * 60 * 1000);
  const ctx = await browser.newContext({ baseURL: env.STAGING_BASE_URL });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Password").fill(who.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/overview/);
  const original = await ctx.cookies();
  await ctx.close();
  const session = readSession(original);
  const broken = withoutUsableRefresh(original);

  const before = await access(browser, broken);
  expect(before.signedIn, "while unexpired, the access token alone is enough").toBe(true);

  await new Promise((r) => setTimeout(r, Math.max(0, session.expires_at * 1000 - Date.now()) + 15_000));

  const direct = await fetch(`${env.STAGING_SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: env.STAGING_PUBLISHABLE_KEY!, authorization: `Bearer ${session.access_token}` },
  });
  expect([401, 403], "the Auth server itself must reject the expired token").toContain(direct.status);

  const expired = await access(browser, broken);
  expect(expired.signedIn, "an expired token with no usable refresh token is signed out").toBe(false);
  expect(expired.api, "and protected API routes refuse it").toBe(401);

  const renewed = await access(browser, original);
  expect(renewed.signedIn, "the untouched session renews through its real refresh token").toBe(true);
  expect(readSession(renewed.after).expires_at).toBeGreaterThan(session.expires_at);
});
