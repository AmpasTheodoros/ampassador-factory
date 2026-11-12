/**
 * Publishing providers (docs/content-revenue-engine.md, Phase 1).
 *
 * Buffer contract, from developers.buffer.com (read 2026-11-12), not assumed:
 *   - GraphQL at https://api.buffer.com, `Authorization: Bearer <API key>`; the key acts on the owner's whole account.
 *   - `channels(input:{organizationId})`, `createPost(input:{text, channelId, schedulingType: automatic,
 *     mode: customScheduled, dueAt})` -> `PostActionSuccess { post }` | `MutationError { message }`, `post(input:{id})`,
 *     `posts(input:{organizationId, filter:{status, channelIds}})`.
 *   - Typed mutation errors arrive with HTTP 200 in `data`. Non-recoverable errors use `errors[].extensions.code`
 *     (UNAUTHORIZED, FORBIDDEN, NOT_FOUND, UNEXPECTED, RATE_LIMIT_EXCEEDED). 401 and 429 are also HTTP statuses; a 429
 *     is not processed and does not consume quota.
 *   - There is NO idempotency key. A create whose answer was lost may still have created the post, so callers must
 *     check `findPost` before creating and treat an ambiguous create as "unknown", never retry it blindly.
 * Not verified against a live account yet (no key): the `Post.status` values and `PostInput`; statuses are kept raw.
 */

export type PublishErrorKind =
  /** definitely nothing was created (bad request, auth, rate limit before processing) */
  | "not_sent"
  /** the provider refused the request; nothing was created and retrying the same request will fail again */
  | "rejected"
  /** the request may have been processed; the outcome must be checked before anything is sent again */
  | "unknown";

export class PublishError extends Error {
  constructor(
    public kind: PublishErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "PublishError";
  }
}

export interface ProviderChannel {
  providerChannelId: string;
  /** provider service name, lower case: twitter, instagram, tiktok, linkedin ... */
  network: string;
  /** the social account behind the channel; used to keep one canonical provider per account */
  accountKey: string;
  name: string;
  timezone: string | null;
  disconnected: boolean;
}

export type PostState = "scheduled" | "sent" | "error" | "other";
export interface ProviderPost {
  providerPostId: string;
  state: PostState;
  /** the provider's own status value, verbatim */
  rawStatus: string;
  text?: string;
  dueAt?: string | null;
  error?: string | null;
}

export interface Publisher {
  readonly provider: "buffer" | "mock";
  listChannels(): Promise<ProviderChannel[]>;
  /** A post with this exact text already scheduled or sent on the channel within a minute of dueAt, or null. */
  findPost(q: { channelId: string; text: string; dueAt: string }): Promise<ProviderPost | null>;
  /** Creates one scheduled post. Throws PublishError. `media.url` must stay publicly reachable until the post publishes. */
  schedule(q: ScheduleRequest): Promise<ProviderPost>;
  getPost(providerPostId: string): Promise<ProviderPost>;
}

export interface ScheduleRequest {
  channelId: string;
  text: string;
  dueAt: string;
  /** provider network of the channel (twitter, instagram, tiktok...): selects the per-network metadata */
  network?: string;
  media?: { kind: "video"; url: string };
}

/**
 * Per-network metadata for a video post (developers.buffer.com PostInputMetaData, read 2026-11-12): Instagram needs
 * `type` and `shouldShareToFeed`; a short vertical video is a Reel. TikTok and X need nothing for video.
 */
export function videoMetadata(network?: string): Record<string, unknown> | undefined {
  if (network === "instagram") return { instagram: { type: "reel", shouldShareToFeed: true } };
  return undefined;
}

export function postState(raw: string | null | undefined): PostState {
  const s = String(raw ?? "").toLowerCase();
  if (s === "sent" || s === "published") return "sent";
  if (s === "error" || s === "failed") return "error";
  if (s === "scheduled" || s === "pending" || s === "buffer") return "scheduled";
  return "other";
}

const sameMinute = (a?: string | null, b?: string | null) => !!a && !!b && Math.abs(new Date(a).getTime() - new Date(b).getTime()) < 60_000;

// ----------------------------------------------------------------------------------------------------------- Buffer

export const BUFFER_ENDPOINT = "https://api.buffer.com";

type Fetch = typeof fetch;
interface GqlError {
  message: string;
  extensions?: { code?: string };
}

export class BufferPublisher implements Publisher {
  readonly provider = "buffer" as const;
  private readonly endpoint: string;
  private readonly fetch: Fetch;
  private readonly timeoutMs: number;
  private orgByChannel = new Map<string, string>();

  constructor(opts: { apiKey: string; endpoint?: string; fetch?: Fetch; timeoutMs?: number }) {
    if (!opts.apiKey) throw new PublishError("rejected", "BUFFER_API_KEY is not set");
    const endpoint = opts.endpoint ?? BUFFER_ENDPOINT;
    if (!/^https:\/\//.test(endpoint) && !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(endpoint))
      throw new PublishError("rejected", "The Buffer endpoint must be https");
    this.endpoint = endpoint;
    this.apiKey = opts.apiKey;
    this.fetch = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }
  private readonly apiKey: string;

  /**
   * One GraphQL call. `mutation` marks calls with an external effect: for those, any failure after the request may have
   * reached Buffer is "unknown"; for reads it is just an error.
   */
  private async gql<T>(query: string, variables: Record<string, unknown>, mutation = false): Promise<T> {
    let res: Response;
    try {
      res = await this.fetch(this.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      // the request may have left before the connection failed or timed out
      throw new PublishError(mutation ? "unknown" : "not_sent", `Buffer request failed: ${(e as Error).message}`);
    }
    if (res.status === 401 || res.status === 403) throw new PublishError("rejected", `Buffer refused the API key (HTTP ${res.status})`);
    if (res.status === 429) throw new PublishError("not_sent", `Buffer rate limit (retry after ${res.headers.get("retry-after") ?? "?"}s)`);
    if (res.status >= 500) throw new PublishError(mutation ? "unknown" : "not_sent", `Buffer HTTP ${res.status}`);
    let body: { data?: T; errors?: GqlError[] };
    try {
      body = (await res.json()) as typeof body;
    } catch {
      throw new PublishError(mutation ? "unknown" : "not_sent", `Buffer returned an unreadable answer (HTTP ${res.status})`);
    }
    if (body.errors?.length) {
      const code = body.errors[0]!.extensions?.code ?? "";
      const msg = body.errors.map((e) => e.message).join("; ");
      if (code === "RATE_LIMIT_EXCEEDED") throw new PublishError("not_sent", `Buffer rate limit: ${msg}`);
      if (["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND", "GRAPHQL_VALIDATION_FAILED", "BAD_USER_INPUT"].includes(code) || res.status === 400)
        throw new PublishError("rejected", `Buffer: ${msg}`);
      throw new PublishError(mutation ? "unknown" : "not_sent", `Buffer: ${msg}`);
    }
    if (!body.data) throw new PublishError(mutation ? "unknown" : "not_sent", "Buffer returned no data");
    return body.data;
  }

  async listChannels(): Promise<ProviderChannel[]> {
    const { account } = await this.gql<{ account: { organizations: { id: string; name: string }[] } }>(
      `query { account { organizations { id name } } }`,
      {},
    );
    const out: ProviderChannel[] = [];
    for (const org of account.organizations) {
      const { channels } = await this.gql<{
        channels: {
          id: string;
          name: string;
          displayName?: string | null;
          service: string;
          timezone?: string | null;
          serviceId?: string | null;
          isDisconnected?: boolean | null;
        }[];
      }>(`query($input: ChannelsInput!) { channels(input: $input) { id name displayName service timezone serviceId isDisconnected } }`, {
        input: { organizationId: org.id },
      });
      for (const c of channels) {
        this.orgByChannel.set(c.id, org.id);
        const network = String(c.service).toLowerCase();
        out.push({
          providerChannelId: c.id,
          network,
          accountKey: `${network}:${c.serviceId || c.name}`,
          name: c.displayName || c.name,
          timezone: c.timezone ?? null,
          disconnected: !!c.isDisconnected,
        });
      }
    }
    return out;
  }

  private async orgFor(channelId: string): Promise<string> {
    const hit = this.orgByChannel.get(channelId);
    if (hit) return hit;
    const { channel } = await this.gql<{ channel: { organizationId: string } }>(
      `query($input: ChannelInput!) { channel(input: $input) { organizationId } }`,
      { input: { id: channelId } },
    );
    this.orgByChannel.set(channelId, channel.organizationId);
    return channel.organizationId;
  }

  async findPost(q: { channelId: string; text: string; dueAt: string }): Promise<ProviderPost | null> {
    const organizationId = await this.orgFor(q.channelId);
    const { posts } = await this.gql<{
      posts: { edges: { node: { id: string; text: string; dueAt?: string | null; status?: string } }[] };
    }>(`query($input: PostsInput!) { posts(first: 100, input: $input) { edges { node { id text dueAt status } } } }`, {
      input: { organizationId, filter: { channelIds: [q.channelId], status: ["scheduled", "sent"] } },
    });
    const hit = posts.edges.map((e) => e.node).find((n) => n.text === q.text && sameMinute(n.dueAt, q.dueAt));
    return hit
      ? { providerPostId: hit.id, state: postState(hit.status), rawStatus: String(hit.status ?? ""), text: hit.text, dueAt: hit.dueAt }
      : null;
  }

  async schedule(q: ScheduleRequest): Promise<ProviderPost> {
    const meta = q.media ? videoMetadata(q.network) : undefined;
    const data = await this.gql<{
      createPost: { post?: { id: string; text: string; dueAt?: string | null; status?: string }; message?: string };
    }>(
      `mutation($input: CreatePostInput!) { createPost(input: $input) {
         ... on PostActionSuccess { post { id text dueAt status } }
         ... on MutationError { message } } }`,
      {
        input: {
          text: q.text,
          channelId: q.channelId,
          schedulingType: "automatic",
          mode: "customScheduled",
          dueAt: q.dueAt,
          ...(q.media ? { assets: [{ video: { url: q.media.url } }] } : {}),
          ...(meta ? { metadata: meta } : {}),
        },
      },
      true,
    );
    const r = data.createPost;
    if (!r?.post) throw new PublishError("rejected", `Buffer did not create the post: ${r?.message ?? "no post returned"}`);
    return {
      providerPostId: r.post.id,
      state: postState(r.post.status ?? "scheduled"),
      rawStatus: String(r.post.status ?? "scheduled"),
      text: r.post.text,
      dueAt: r.post.dueAt,
    };
  }

  async getPost(providerPostId: string): Promise<ProviderPost> {
    const { post } = await this.gql<{ post: { id: string; text: string; dueAt?: string | null; status?: string } }>(
      `query($input: PostInput!) { post(input: $input) { id text dueAt status } }`,
      { input: { id: providerPostId } },
    );
    return {
      providerPostId: post.id,
      state: postState(post.status),
      rawStatus: String(post.status ?? ""),
      text: post.text,
      dueAt: post.dueAt,
    };
  }
}

// ------------------------------------------------------------------------------------------------------------- mock

/**
 * In-process stand-in with Buffer's semantics (no idempotency key, posts become "sent" once due). For unit tests and the
 * local E2E runtime only: hosts refuse it (see the app config). `failNext` simulates provider failures.
 */
export class MockPublisher implements Publisher {
  readonly provider = "mock" as const;
  posts = new Map<string, { id: string; channelId: string; text: string; dueAt: string; status: string }>();
  creates = 0;
  failNext: PublishErrorKind | "unknown_but_created" | null = null;
  /** like Buffer, fetch the media URL without credentials; records what was fetched */
  fetchMedia = false;
  fetched: { url: string; status: number; bytes: number; sha256: string | null }[] = [];
  scheduled: ScheduleRequest[] = [];
  constructor(
    public channels: ProviderChannel[] = [
      {
        providerChannelId: "mock-x-1",
        network: "twitter",
        accountKey: "twitter:mock-account",
        name: "@mock_account (test)",
        timezone: "Europe/Athens",
        disconnected: false,
      },
    ],
    private now: () => number = Date.now,
  ) {}
  async listChannels() {
    return this.channels;
  }
  private view(p: { id: string; text: string; dueAt: string; status: string }): ProviderPost {
    const status = p.status === "scheduled" && new Date(p.dueAt).getTime() <= this.now() ? "sent" : p.status;
    return { providerPostId: p.id, state: postState(status), rawStatus: status, text: p.text, dueAt: p.dueAt };
  }
  async findPost(q: { channelId: string; text: string; dueAt: string }) {
    const p = [...this.posts.values()].find((x) => x.channelId === q.channelId && x.text === q.text && sameMinute(x.dueAt, q.dueAt));
    return p ? this.view(p) : null;
  }
  async schedule(q: ScheduleRequest) {
    const f = this.failNext;
    this.failNext = null;
    if (f === "not_sent" || f === "rejected" || f === "unknown") throw new PublishError(f, `mock ${f}`);
    if (!this.channels.some((c) => c.providerChannelId === q.channelId)) throw new PublishError("rejected", "mock: unknown channel");
    if (q.media && this.fetchMedia) {
      // Buffer fetches media itself, with no credentials; a URL behind sign-in fails here exactly as it would there
      const r = await fetch(q.media.url, { redirect: "manual" }).catch(() => null);
      const buf = r && r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
      const { createHash } = await import("node:crypto");
      this.fetched.push({
        url: q.media.url,
        status: r?.status ?? 0,
        bytes: buf?.length ?? 0,
        sha256: buf ? createHash("sha256").update(buf).digest("hex") : null,
      });
      if (!buf) throw new PublishError("rejected", `mock: media not reachable without credentials (HTTP ${r?.status ?? "error"})`);
    }
    this.scheduled.push(q);
    this.creates++;
    const p = { id: `mock-post-${this.creates}`, channelId: q.channelId, text: q.text, dueAt: q.dueAt, status: "scheduled" };
    this.posts.set(p.id, p);
    if (f === "unknown_but_created") throw new PublishError("unknown", "mock: answer lost after the post was created");
    return this.view(p);
  }
  async getPost(id: string) {
    const p = this.posts.get(id);
    if (!p) throw new PublishError("rejected", "mock: no such post");
    return this.view(p);
  }
}
