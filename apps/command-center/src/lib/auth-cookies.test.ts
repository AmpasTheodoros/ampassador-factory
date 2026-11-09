import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

/** Goes through the two real call sites: deleting either `cookieOptions` line must fail here. */
type Options = {
  cookieOptions?: Record<string, unknown>;
  cookies: { setAll: (l: { name: string; value: string; options: object }[], h: Record<string, string>) => void };
};
const created: { key: string; options: Options }[] = [];
let refreshOnGetUser = false;
vi.mock("@supabase/ssr", () => ({
  createServerClient: (_url: string, key: string, options: Options) => {
    created.push({ key, options });
    return {
      auth: {
        getUser: async () => {
          if (refreshOnGetUser)
            options.cookies.setAll([{ name: "sb-x-auth-token", value: "renewed", options: {} }], { "cache-control": "private, no-store" });
          return { data: { user: null }, error: null };
        },
      },
    };
  },
}));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set: () => {} }), headers: async () => new Headers() }));

const PUBLISHABLE = "sb_publishable_test-only";

describe("Supabase session cookies", () => {
  beforeEach(() => {
    created.length = 0;
    refreshOnGetUser = false;
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://abcdefghijklmnopqrst.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", PUBLISHABLE);
    vi.stubEnv("AAF_APP_ORIGIN", "https://preview.example.vercel.app");
  });
  afterEach(() => vi.unstubAllEnvs());

  const expectLocked = () => {
    expect(created).toHaveLength(1);
    expect(created[0]!.key).toBe(PUBLISHABLE);
    expect(created[0]!.options.cookieOptions).toMatchObject({ secure: true, httpOnly: true, sameSite: "lax" });
  };

  it("the session refresh in the proxy issues Secure, HttpOnly cookies on https", async () => {
    const { proxy } = await import("../proxy");
    await proxy(new NextRequest("https://preview.example.vercel.app/overview"));
    expectLocked();
  });

  it("sign-in and sign-out through the auth provider issue Secure, HttpOnly cookies on https", async () => {
    const { getAuth } = await import("./auth");
    const auth = await getAuth();
    await auth!.getUser();
    expectLocked();
  });

  it("a refresh reaches Server Components in this request, and the response cannot be cached", async () => {
    refreshOnGetUser = true;
    const { proxy } = await import("../proxy");
    const res = await proxy(new NextRequest("https://preview.example.vercel.app/overview", { headers: { cookie: "sb-x-auth-token=old" } }));
    expect(res.headers.get("x-middleware-request-cookie")).toContain("sb-x-auth-token=renewed");
    expect(res.headers.get("x-middleware-request-cookie")).not.toContain("old");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("only a plain-http local origin may omit Secure", async () => {
    const { authCookieOptions } = await import("./auth/cookie-options");
    expect(authCookieOptions("http://localhost:3211").secure).toBe(false);
    expect(authCookieOptions(undefined).secure).toBe(false);
  });
});
