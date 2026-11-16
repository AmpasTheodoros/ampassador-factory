/**
 * Ported from simply-clone src/tracker/social/http.ts (2026-11-16). Provider HTTP helpers that never put a URL or a token in an error.
 */
/** Remove credentials, tokens and URLs (which may embed keys) from text bound for logs or the database. Ported from simply-clone src/lib/safe-log.ts. */
export function safeLogMessage(value: unknown): string {
  const message = value instanceof Error ? value.message : String(value);
  return message
    .replace(/https?:\/\/\S+/gi, "[redacted-url]")
    .replace(/\b(api[_-]?key|key|token|secret|password|authorization|code)\s*[:=]\s*[^\s,;&]+/gi, "$1=[redacted]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]")
    .replace(/\bya29\.[A-Za-z0-9._-]+/g, "[redacted-token]")
    .replace(/\b1\/\/[A-Za-z0-9._-]{20,}/g, "[redacted-token]");
}

export type FetchLike = typeof fetch;

export class ProviderError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number,
    message: string,
  ) {
    super(`${provider} ${status}: ${message}`);
  }
}

/** Provider error text without tokens or signed URLs. */
function describe(body: unknown): string {
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    const err = (b.error ?? b) as Record<string, unknown>;
    const parts = [err.message, err.error_user_msg, err.code, err.error_subcode, b.message, b.serviceErrorCode].filter((x) => x != null && x !== "");
    if (parts.length) return safeLogMessage(parts.join(" | "));
  }
  return safeLogMessage(String(body).slice(0, 300));
}

/** JSON request; throws ProviderError on a non-2xx answer. Never includes the URL (it may carry a token) in errors. */
export async function requestJson<T = Record<string, unknown>>(
  fetchImpl: FetchLike,
  provider: string,
  url: string,
  init: RequestInit = {},
): Promise<{ status: number; headers: Headers; body: T }> {
  const res = await fetchImpl(url, init);
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    // keep text
  }
  if (!res.ok) throw new ProviderError(provider, res.status, describe(body));
  return { status: res.status, headers: res.headers, body: body as T };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Poll until `done` returns a value, or fail after `timeoutMs`. */
export async function pollUntil<T>(
  check: () => Promise<T | undefined>,
  opts: { intervalMs: number; timeoutMs: number; wait?: (ms: number) => Promise<unknown>; what: string },
): Promise<T> {
  const wait = opts.wait ?? sleep;
  const deadline = Date.now() + opts.timeoutMs;
  for (;;) {
    const v = await check();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${opts.what}`);
    await wait(opts.intervalMs);
  }
}
