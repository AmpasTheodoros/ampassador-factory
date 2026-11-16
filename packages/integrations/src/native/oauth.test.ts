import { describe, expect, it } from "vitest";
import { authorizeUrl, choosePage, completeLinkedIn, completeMeta, completeYouTube, missingSettings, OAUTH_PLATFORMS, OAUTH_SCOPES, oauthApp, publicOrigin, redirectUri } from "./oauth";
import { credentialsFromConnections, mergeCredentials, summarize } from "./vault";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function stub(routes: [RegExp, (url: string, init?: RequestInit) => Response][]) {
  const calls: string[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    const r = routes.find(([re]) => re.test(url));
    if (!r) throw new Error(`unexpected ${url}`);
    return r[1](url, init);
  }) as typeof fetch;
  return { f, calls };
}

const app = { clientId: "APP", clientSecret: "SECRET" };

describe("authorizeUrl", () => {
  it("asks each platform for the scopes in OAUTH_SCOPES", () => {
    for (const p of OAUTH_PLATFORMS) {
      const u = new URL(authorizeUrl(p, app, redirectUri("https://site.example", p), "st"));
      expect(u.searchParams.get("scope")).toBe(OAUTH_SCOPES[p]);
      expect(u.searchParams.get("state")).toBe("st");
      expect(u.searchParams.get("redirect_uri")).toBe(`https://site.example/api/social/${p}/callback`);
    }
  });
  it("uses the Login for Business configuration instead of a scope when one is set", () => {
    const u = new URL(authorizeUrl("meta", { ...app, configId: "CFG" }, "https://x/cb", "st"));
    expect(u.searchParams.get("config_id")).toBe("CFG");
    expect(u.searchParams.has("scope")).toBe(false);
  });
});

describe("YouTube login", () => {
  it("asks Google for offline access so the VPS gets a refresh token", () => {
    const u = new URL(authorizeUrl("youtube", app, "https://x/api/social/youtube/callback", "st"));
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent");
  });
  it("refuses a login that returned no refresh token", async () => {
    const { f } = stub([[/oauth2\.googleapis\.com\/token/, () => json({ access_token: "a", scope: "https://www.googleapis.com/auth/youtube.upload" })]]);
    await expect(completeYouTube(f, app, "https://x/cb", "C")).rejects.toThrow(/refresh token/);
  });
  it("keeps the refresh token and the channel", async () => {
    const { f } = stub([
      [/oauth2\.googleapis\.com\/token/, () => json({ access_token: "a", refresh_token: "r", scope: "https://www.googleapis.com/auth/youtube.upload" })],
      [/channels\?part=snippet&mine=true/, () => json({ items: [{ id: "UC1", snippet: { title: "Theodoros Ampas", customUrl: "@theodorosampas" } }] })],
    ]);
    expect(await completeYouTube(f, app, "https://x/cb", "C")).toMatchObject({ channelId: "UC1", refreshToken: "r", handle: "@theodorosampas" });
  });
});

describe("publicOrigin", () => {
  it("prefers the configured URL, else the forwarded host, never the internal request URL", () => {
    const req = new Request("http://localhost:3000/api/social/meta/connect", {
      headers: { "x-forwarded-proto": "https", "x-forwarded-host": "simplyclone.vercel.app" },
    });
    expect(publicOrigin(req, "https://site.example/")).toBe("https://site.example");
    expect(publicOrigin(req)).toBe("https://simplyclone.vercel.app");
    expect(publicOrigin(new Request("http://localhost:3100/x"))).toBe("http://localhost:3100");
  });
});

describe("settings", () => {
  it("names what is missing", () => {
    expect(missingSettings("threads", oauthApp("threads", {}))).toEqual(["THREADS_APP_ID", "THREADS_APP_SECRET"]);
    expect(missingSettings("linkedin", oauthApp("linkedin", { LINKEDIN_CLIENT_ID: "a", LINKEDIN_CLIENT_SECRET: "b" }))).toEqual([]);
  });
});

describe("choosePage", () => {
  const a = { id: "1", name: "A" };
  const b = { id: "2", name: "B", instagram_business_account: { id: "ig" } };
  it("takes the only Page, else the only one with Instagram, else refuses", () => {
    expect(choosePage([a]).id).toBe("1");
    expect(choosePage([a, b]).id).toBe("2");
    expect(() => choosePage([b, { ...b, id: "3", name: "C" }])).toThrow(/several Pages/);
    expect(() => choosePage([])).toThrow(/any Facebook Page/);
  });
  it("honours a pinned Page and refuses when it was not granted", () => {
    expect(choosePage([a, b], "1").id).toBe("1");
    expect(() => choosePage([a], "9")).toThrow(/FACEBOOK_PAGE_ID/);
  });
});

describe("completeMeta", () => {
  it("exchanges for a long-lived token and keeps the Page token and Instagram id", async () => {
    const { f, calls } = stub([
      [/oauth\/access_token\?client_id=/, () => json({ access_token: "short" })],
      [/grant_type=fb_exchange_token/, () => json({ access_token: "long", expires_in: 5_184_000 })],
      [/\/me\/accounts/, () => json({ data: [{ id: "P1", name: "theodorosampas.com", access_token: "pagetok", instagram_business_account: { id: "IG1", username: "theodorosampas" } }] })],
    ]);
    const c = await completeMeta(f, app, "https://x/api/social/meta/callback", "CODE");
    expect(c).toMatchObject({ pageId: "P1", pageToken: "pagetok", userToken: "long", instagramUserId: "IG1", instagramUsername: "theodorosampas" });
    expect(calls[2]).toContain("access_token=long");
  });
});

describe("completeLinkedIn", () => {
  it("refuses a grant without posting permission", async () => {
    const { f } = stub([[/accessToken/, () => json({ access_token: "t", scope: "openid,profile" })]]);
    await expect(completeLinkedIn(f, app, "https://x/cb", "C")).rejects.toThrow(/w_member_social/);
  });
  it("records the member URN", async () => {
    const { f } = stub([
      [/accessToken/, () => json({ access_token: "t", expires_in: 100, scope: "openid,profile,w_member_social" })],
      [/userinfo/, () => json({ sub: "ZDP", name: "Theodoros Ampas" })],
    ]);
    expect(await completeLinkedIn(f, app, "https://x/cb", "C")).toMatchObject({ personUrn: "urn:li:person:ZDP", token: "t" });
  });
});

describe("connections", () => {
  const conns = {
    meta: { pageId: "P", pageName: "Page", pageToken: "pt", userToken: "ut", instagramUserId: "IG", instagramUsername: "me", connectedAt: "2026-10-12T00:00:00Z" },
    linkedin: { personUrn: "urn:li:person:x", name: "T", token: "lt", connectedAt: "2026-10-12T00:00:00Z" },
  };
  it("become publisher credentials, with explicit env values winning and empty ones ignored", () => {
    const merged = mergeCredentials(credentialsFromConnections(conns), { facebookPageId: "", linkedinToken: "override" });
    expect(merged).toMatchObject({ facebookPageId: "P", facebookPageToken: "pt", instagramUserId: "IG", metaUserToken: "ut", linkedinToken: "override" });
    expect(merged.threadsToken).toBeUndefined();
  });
  it("summaries carry no tokens", () => {
    const text = JSON.stringify(summarize(conns));
    for (const secret of ['"pt"', '"ut"', '"lt"']) expect(text).not.toContain(secret);
    expect(text).toContain("Instagram @me");
  });
});
