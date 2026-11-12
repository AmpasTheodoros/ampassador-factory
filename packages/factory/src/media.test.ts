import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { SupabaseMediaStore, LocalMediaStore, startFakeStorage, parseRange, TUS_CHUNK, MAX_STANDARD_UPLOAD, type FakeStorage } from "./index";

const SECRET = "k";
let st: FakeStorage;
let dir: string;
let file: string;
const bytes = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251));
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const sb = () => new SupabaseMediaStore({ url: st.url, secretKey: SECRET, privateBucket: "priv", publicBucket: "pub", screensBucket: "shots" });

beforeEach(async () => {
  st = await startFakeStorage({ secretKey: SECRET, privateBuckets: ["priv", "shots"], publicBuckets: ["pub"] });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "aaf-media-test-"));
  file = path.join(dir, "v.mp4");
  fs.writeFileSync(file, bytes);
});
afterEach(async () => {
  await st.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("SupabaseMediaStore (REST double)", () => {
  it("uploads with the secret key, never overwrites, and verifies the stored bytes", async () => {
    const o = await sb().put("ws/p/r1/abc.mp4", file, "video/mp4");
    expect(o).toMatchObject({ bytes: 5000, sha256: sha(bytes) });
    expect(st.requests.find((r) => r.method === "POST")!.auth).toBe(true);
    // same key, same bytes: accepted (a retry after a lost answer); different bytes: refused, never overwritten
    await expect(sb().put("ws/p/r1/abc.mp4", file, "video/mp4")).resolves.toMatchObject({ sha256: sha(bytes) });
    fs.writeFileSync(file, Buffer.from("different"));
    await expect(sb().put("ws/p/r1/abc.mp4", file, "video/mp4")).rejects.toThrow(/does not match/);
    expect(sha(st.objects.get("priv/ws/p/r1/abc.mp4")!.body)).toBe(sha(bytes));
  });

  it("passes byte ranges through (206), and slices itself when the store ignores Range", async () => {
    await sb().put("a/b.mp4", file, "video/mp4");
    const r = await sb().read("a/b.mp4", "bytes=100-199");
    expect(r).toMatchObject({ status: 206, start: 100, end: 199, size: 5000 });
    expect(Buffer.from(r.body!).equals(bytes.subarray(100, 200))).toBe(true);
    st.ignoreRange = true;
    const s = await sb().read("a/b.mp4", "bytes=4990-");
    expect(s).toMatchObject({ status: 206, start: 4990, end: 4999, size: 5000 });
    expect((await sb().read("a/b.mp4", "bytes=9000-")).status).toBe(416);
  });

  it("a public copy is verified through its public URL with NO credentials; unpublish removes it", async () => {
    await sb().put("a/b.mp4", file, "video/mp4");
    const p = await sb().publish("a/b.mp4", sha(bytes), "0123456789abcdef.mp4");
    expect(p.url).toMatch(new RegExp(`^${st.url}/storage/v1/object/public/pub/[0-9a-f]{32}/0123456789abcdef\\.mp4$`));
    const pubReq = st.requests.filter((r) => r.path.startsWith("/object/public/"));
    expect(pubReq.length).toBe(1);
    expect(pubReq[0]!.auth).toBe(false);
    expect((await fetch(p.url)).ok).toBe(true);
    await sb().unpublish("pub", p.key);
    expect((await fetch(p.url)).ok).toBe(false);
    await expect(sb().unpublish("priv", "a/b.mp4")).rejects.toThrow(/Only public copies/);
  });

  it("refuses to publish when the stored file no longer matches the approved sha-256, and cleans up the copy", async () => {
    await sb().put("a/b.mp4", file, "video/mp4");
    await expect(sb().publish("a/b.mp4", "0".repeat(64), "0123456789abcdef.mp4")).rejects.toThrow(/does not match the approved file/);
    expect([...st.objects.keys()].filter((k) => k.startsWith("pub/"))).toEqual([]);
  });

  it("rejects path traversal, an insecure URL and identical buckets", async () => {
    await expect(sb().put("../x.mp4", file, "video/mp4")).rejects.toThrow(/Invalid media key/);
    expect(() => new SupabaseMediaStore({ url: "http://example.com", secretKey: "k", privateBucket: "a", publicBucket: "b" })).toThrow(
      /https/,
    );
    expect(() => new SupabaseMediaStore({ url: "https://x.supabase.co", secretKey: "k", privateBucket: "a", publicBucket: "a" })).toThrow(
      /differ/,
    );
  });
});

describe("SupabaseMediaStore: files larger than 6 MB (resumable / TUS)", () => {
  // 15.5 MB: two full 6 MB chunks and a short last one (an 11.7 MB SaaS Demo render is the real case)
  const big = Buffer.alloc(TUS_CHUNK * 2 + 3_500_000);
  for (let i = 0; i < big.length; i += 4096) big[i] = (i / 4096) % 256;
  const writeBig = () => {
    const f = path.join(dir, "big.mp4");
    fs.writeFileSync(f, big);
    return f;
  };

  it("uploads in exact 6 MB chunks through /upload/resumable, then verifies size and sha-256 by reading back", async () => {
    const o = await sb().put("ws/p/r2/big.mp4", writeBig(), "video/mp4");
    expect(o).toMatchObject({ bytes: big.length, sha256: sha(big) });
    expect(st.tusChunks).toEqual([TUS_CHUNK, TUS_CHUNK, big.length - 2 * TUS_CHUNK]);
    // the standard endpoint was not used for it, and every call carried the secret key
    expect(st.requests.some((r) => r.method === "POST" && r.path.startsWith("/object/priv/"))).toBe(false);
    expect(st.requests.filter((r) => r.path.startsWith("/upload/resumable")).every((r) => r.auth)).toBe(true);
    expect(sha(st.objects.get("priv/ws/p/r2/big.mp4")!.body)).toBe(sha(big));
  });

  it("a dropped chunk answer resumes from the server's offset (HEAD) without re-sending or corrupting", async () => {
    st.dropNextPatchAnswer = true; // the first chunk arrives but the client never hears back
    const o = await sb().put("ws/p/r2/big.mp4", writeBig(), "video/mp4");
    expect(o.sha256).toBe(sha(big));
    expect(st.requests.filter((r) => r.method === "HEAD").length).toBe(1);
    expect(st.tusChunks).toEqual([TUS_CHUNK, TUS_CHUNK, big.length - 2 * TUS_CHUNK]); // nothing sent twice
  });

  it("a retry after the object already exists accepts identical bytes only; small files keep the standard path", async () => {
    const f = writeBig();
    await sb().put("ws/p/r2/big.mp4", f, "video/mp4");
    await expect(sb().put("ws/p/r2/big.mp4", f, "video/mp4")).resolves.toMatchObject({ sha256: sha(big) });
    big[10] = 99;
    await expect(sb().put("ws/p/r2/big.mp4", writeBig(), "video/mp4")).rejects.toThrow(/does not match/);
    big[10] = 0;
    expect(bytes.length).toBeLessThan(MAX_STANDARD_UPLOAD);
    await sb().put("ws/p/r1/small.mp4", file, "video/mp4");
    expect(st.tusChunks.length).toBe(3); // the small file added no TUS chunk
  });

  it("screenshots (<ws>/screens/...) go to their own private bucket; renders stay in the video bucket", async () => {
    await sb().put("ws/screens/abc.png", file, "image/png");
    expect(st.objects.has("shots/ws/screens/abc.png")).toBe(true);
    expect(st.objects.has("priv/ws/screens/abc.png")).toBe(false);
    expect((await sb().read("ws/screens/abc.png")).body!.length).toBe(5000);
    expect((await fetch(`${st.url}/storage/v1/object/public/shots/ws/screens/abc.png`)).ok).toBe(false);
  });

  it("uses the direct storage hostname for hosted projects", () => {
    const s = new SupabaseMediaStore({ url: "https://abcdefgh.supabase.co", secretKey: "k", privateBucket: "a", publicBucket: "b" });
    expect((s as unknown as { tusBase(): string }).tusBase()).toBe("https://abcdefgh.storage.supabase.co/storage/v1");
  });
});

describe("LocalMediaStore and ranges", () => {
  it("stores atomically, refuses overwrite with different bytes, publishes under an unguessable path", async () => {
    const l = new LocalMediaStore(path.join(dir, "root"), "http://localhost/api/public-media");
    await l.put("w/p/r1/x.mp4", file, "video/mp4");
    const p = await l.publish("w/p/r1/x.mp4", sha(bytes), "0123456789abcdef.mp4");
    expect(p.url).toMatch(/^http:\/\/localhost\/api\/public-media\/[0-9a-f]{32}\/0123456789abcdef\.mp4$/);
    expect(sha(l.readPublic(p.key)!)).toBe(sha(bytes));
    fs.writeFileSync(file, "other");
    await expect(l.put("w/p/r1/x.mp4", file, "video/mp4")).rejects.toThrow(/refusing to overwrite/);
  });
  it("parses ranges", () => {
    expect(parseRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=200-", 100)).toBe("invalid");
    expect(parseRange(null, 100)).toBeNull();
  });
});
