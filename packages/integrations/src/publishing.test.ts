import { describe, it, expect } from "vitest";
import { BufferPublisher, MockPublisher, PublishError, postState } from "./publishing";
import { PLATFORMS, validatePost, zonedToUtc, formatInZone } from "./platforms";

/** A fake Buffer endpoint replaying the documented response shapes (developers.buffer.com, 2026-11-12). */
function fakeBuffer(
  handler: (
    body: { query: string; variables: Record<string, any> },
    auth: string | null,
  ) => { status?: number; json?: unknown; headers?: Record<string, string>; throws?: Error },
) {
  const calls: { query: string; variables: Record<string, any> }[] = [];
  const f = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push(body);
    const r = handler(body, new Headers(init.headers).get("authorization"));
    if (r.throws) throw r.throws;
    return new Response(JSON.stringify(r.json ?? {}), {
      status: r.status ?? 200,
      headers: { "content-type": "application/json", ...(r.headers ?? {}) },
    });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const buffer = (f: typeof fetch) => new BufferPublisher({ apiKey: "test-key", fetch: f });
const Q = { channelId: "ch1", text: "hello", dueAt: "2026-11-20T07:30:00.000Z" };

describe("BufferPublisher", () => {
  it("sends the key as a Bearer token and lists channels across organizations", async () => {
    const { f, calls } = fakeBuffer((b, auth) => {
      expect(auth).toBe("Bearer test-key");
      if (b.query.includes("account")) return { json: { data: { account: { organizations: [{ id: "org1", name: "Org" }] } } } };
      return {
        json: {
          data: {
            channels: [
              {
                id: "ch1",
                name: "theo",
                displayName: "Theo",
                service: "twitter",
                timezone: "Europe/Athens",
                serviceId: "123",
                isDisconnected: false,
              },
            ],
          },
        },
      };
    });
    const list = await buffer(f).listChannels();
    expect(list).toEqual([
      {
        providerChannelId: "ch1",
        network: "twitter",
        accountKey: "twitter:123",
        name: "Theo",
        timezone: "Europe/Athens",
        disconnected: false,
      },
    ]);
    expect(calls[1]!.variables).toEqual({ input: { organizationId: "org1" } });
  });

  it("creates a custom-scheduled automatic post with dueAt in UTC", async () => {
    const { f, calls } = fakeBuffer(() => ({
      json: { data: { createPost: { post: { id: "p1", text: "hello", dueAt: Q.dueAt, status: "scheduled" } } } },
    }));
    expect(await buffer(f).schedule(Q)).toMatchObject({ providerPostId: "p1", state: "scheduled", rawStatus: "scheduled" });
    expect(calls[0]!.query).toMatch(/createPost/);
    expect(calls[0]!.variables).toEqual({
      input: { text: "hello", channelId: "ch1", schedulingType: "automatic", mode: "customScheduled", dueAt: Q.dueAt },
    });
  });

  it("a typed MutationError (HTTP 200) means nothing was created: rejected", async () => {
    const { f } = fakeBuffer(() => ({ json: { data: { createPost: { message: "Text is required" } } } }));
    await expect(buffer(f).schedule(Q)).rejects.toMatchObject({ kind: "rejected", message: expect.stringContaining("Text is required") });
  });

  it("classifies failures: 401 rejected, 429 not_sent, 5xx and network failure on a create unknown", async () => {
    await expect(buffer(fakeBuffer(() => ({ status: 401 })).f).schedule(Q)).rejects.toMatchObject({ kind: "rejected" });
    await expect(buffer(fakeBuffer(() => ({ status: 429, headers: { "retry-after": "753" } })).f).schedule(Q)).rejects.toMatchObject({
      kind: "not_sent",
      message: expect.stringContaining("753"),
    });
    await expect(buffer(fakeBuffer(() => ({ status: 502 })).f).schedule(Q)).rejects.toMatchObject({ kind: "unknown" });
    await expect(buffer(fakeBuffer(() => ({ throws: new Error("socket hang up") })).f).schedule(Q)).rejects.toMatchObject({
      kind: "unknown",
    });
    await expect(
      buffer(fakeBuffer(() => ({ json: { errors: [{ message: "slow down", extensions: { code: "RATE_LIMIT_EXCEEDED" } }] } })).f).schedule(
        Q,
      ),
    ).rejects.toMatchObject({ kind: "not_sent" });
    await expect(
      buffer(fakeBuffer(() => ({ json: { errors: [{ message: "boom", extensions: { code: "UNEXPECTED" } }] } })).f).schedule(Q),
    ).rejects.toMatchObject({ kind: "unknown" });
    // a read that fails is never "unknown": nothing could have been created
    await expect(buffer(fakeBuffer(() => ({ throws: new Error("down") })).f).getPost("p1")).rejects.toMatchObject({ kind: "not_sent" });
  });

  it("findPost matches text and time on the channel (within a minute) and ignores others", async () => {
    const { f, calls } = fakeBuffer((b) => {
      if (b.query.includes("channel(")) return { json: { data: { channel: { organizationId: "org1" } } } };
      return {
        json: {
          data: {
            posts: {
              edges: [
                { node: { id: "a", text: "hello", dueAt: "2026-11-21T07:30:00.000Z", status: "scheduled" } },
                { node: { id: "b", text: "hello", dueAt: "2026-11-20T07:30:20.000Z", status: "scheduled" } },
              ],
            },
          },
        },
      };
    });
    expect(await buffer(f).findPost(Q)).toMatchObject({ providerPostId: "b" });
    expect(calls[1]!.variables).toEqual({
      input: { organizationId: "org1", filter: { channelIds: ["ch1"], status: ["scheduled", "sent"] } },
    });
  });

  it("refuses a missing key and a non-https endpoint", () => {
    expect(() => new BufferPublisher({ apiKey: "" })).toThrow(PublishError);
    expect(() => new BufferPublisher({ apiKey: "k", endpoint: "http://api.buffer.com" })).toThrow(/https/);
  });

  it("maps provider statuses conservatively", () => {
    expect([postState("sent"), postState("ERROR"), postState("scheduled"), postState("needs_approval")]).toEqual([
      "sent",
      "error",
      "scheduled",
      "other",
    ]);
  });
});

describe("MockPublisher", () => {
  it("has Buffer's semantics: no idempotency key, posts become sent when due", async () => {
    let now = Date.parse("2026-11-20T07:00:00Z");
    const m = new MockPublisher(undefined, () => now);
    const a = await m.schedule({ channelId: "mock-x-1", text: "t", dueAt: "2026-11-20T07:30:00.000Z" });
    const b = await m.schedule({ channelId: "mock-x-1", text: "t", dueAt: "2026-11-20T07:30:00.000Z" });
    expect(a.providerPostId).not.toBe(b.providerPostId);
    now = Date.parse("2026-11-20T08:00:00Z");
    expect((await m.getPost(a.providerPostId)).state).toBe("sent");
  });
});

describe("platform rules", () => {
  const now = Date.parse("2026-11-12T10:00:00Z");
  it("X: 280 by default, 25,000 only when the owner marked Premium", () => {
    expect(validatePost("twitter", "a".repeat(280), { now })).toEqual([]);
    expect(validatePost("twitter", "a".repeat(281), { now })).toEqual(["X allows 280 characters; this post has 281"]);
    expect(validatePost("twitter", "a".repeat(281), { now, premium: true })).toEqual([]);
    expect(PLATFORMS.twitter!.textLimit).toBe(280);
  });
  it("emoji count double (UTF-16), so a post is never under-counted", () => {
    expect(validatePost("twitter", "😀".repeat(141), { now })[0]).toMatch(/this post has 282/);
  });
  it("Instagram and TikTok need media and are not schedulable in phase 1", () => {
    expect(validatePost("instagram", "hi", { now }).join(" ")).toMatch(/needs media/);
    expect(validatePost("tiktok", "hi", { now }).join(" ")).toMatch(/not available yet/);
    expect(validatePost("mastodon", "hi", { now })).toEqual(["mastodon is not a supported publishing network"]);
  });
  it("time must be 5 minutes to a year ahead", () => {
    expect(validatePost("twitter", "hi", { now, dueAt: "2026-11-12T10:02:00Z" }).join()).toMatch(/5 minutes/);
    expect(validatePost("twitter", "hi", { now, dueAt: "2028-01-01T00:00:00Z" }).join()).toMatch(/year/);
    expect(validatePost("twitter", "hi", { now, dueAt: "nope" }).join()).toMatch(/not a valid date/);
  });
  it("Athens wall-clock time converts to UTC across daylight saving", () => {
    expect(zonedToUtc("2026-11-20T09:30", "Europe/Athens")).toBe("2026-11-20T07:30:00.000Z"); // EET +2
    expect(zonedToUtc("2026-07-01T09:30", "Europe/Athens")).toBe("2026-07-01T06:30:00.000Z"); // EEST +3
    expect(formatInZone("2026-11-20T07:30:00.000Z", "Europe/Athens")).toMatch(/09:30/);
    expect(() => zonedToUtc("20/11/2026", "Europe/Athens")).toThrow();
  });
});
