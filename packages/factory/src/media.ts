import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { DomainError } from "@aaf/core";

/**
 * Durable media (docs/content-factory.md, "Hosted media").
 *
 * - Renders live in a PRIVATE store. They are read only through the app's authenticated media route.
 * - A scheduled video gets a separate PUBLIC copy at an unguessable path (128-bit token): Buffer fetches media itself, at
 *   publish time, from a stable public HTTPS URL, and advises against expiring signed URLs. Deleting the copy revokes it
 *   without touching the private original.
 * - Nothing counts as stored until it has been read back and its sha-256 and size match.
 *
 * Supabase Storage REST shapes follow the official storage-js client (bucket create, object upload without upsert,
 * authenticated download, copy, remove, public object URL); the doc pages do not show all of them, so they are verified
 * against the staging project before first use (see the staging change report).
 */

export type Backend = "local" | "supabase";
export interface StoredObject {
  key: string;
  bytes: number;
  sha256: string;
  contentType: string;
}
export interface RangeRead {
  status: 200 | 206 | 416;
  size: number;
  start: number;
  end: number;
  body: Uint8Array | null;
}
export interface PublicAsset {
  bucket: string;
  key: string;
  url: string;
  bytes: number;
}

export interface MediaStore {
  readonly backend: Backend;
  /** Stores a local file at `key` (never overwrites), then reads it back and verifies size and sha-256. */
  put(key: string, file: string, contentType: string): Promise<StoredObject>;
  /** Reads `key`, optionally a byte range "bytes=a-b". */
  read(key: string, range?: string | null): Promise<RangeRead>;
  /** Copies a private object to a fresh public, unguessable location; verifies the copy. */
  publish(key: string, sha256: string, fileName: string): Promise<PublicAsset>;
  /** Deletes a public copy (revocation). Missing objects are fine. */
  unpublish(bucket: string, key: string): Promise<void>;
}

export const sha256File = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const sha256Buf = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const KEY = /^[0-9a-zA-Z_-]+(\/[0-9a-zA-Z._-]+)*$/;
function checkKey(key: string) {
  if (!KEY.test(key) || key.includes("..")) throw new DomainError("forbidden", "Invalid media key");
}
/** Standard uploads are documented as ideal up to 6 MB; larger files go through the resumable (TUS) endpoint. */
export const MAX_STANDARD_UPLOAD = 6 * 1024 * 1024;
/** Supabase's resumable endpoint requires chunks of exactly 6 MB (only the last may be shorter). */
export const TUS_CHUNK = 6 * 1024 * 1024;
/** Refused before upload: above this a render is almost certainly a mistake (and the Free plan's global limit is 50 MB). */
export const MAX_RENDER_BYTES = 200 * 1024 * 1024;

export function parseRange(range: string | null | undefined, size: number): { start: number; end: number } | "invalid" | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(range ?? "");
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size || start > end) return "invalid";
  return { start, end };
}
function slice(buf: Uint8Array, range: string | null | undefined): RangeRead {
  const r = parseRange(range, buf.length);
  if (r === "invalid") return { status: 416, size: buf.length, start: 0, end: 0, body: null };
  if (!r) return { status: 200, size: buf.length, start: 0, end: buf.length - 1, body: buf };
  return { status: 206, size: buf.length, start: r.start, end: r.end, body: buf.subarray(r.start, r.end + 1) };
}

// -------------------------------------------------------------------------------------------------------- local disk

/** Dev and test backend: a directory on this machine. Public copies are served by the app's /api/public-media route. */
export class LocalMediaStore implements MediaStore {
  readonly backend = "local" as const;
  constructor(
    private root: string,
    /** absolute origin + path prefix under which public copies are reachable without sign-in */
    private publicBase: string,
  ) {}
  private file(key: string, area: "private" | "public" = "private") {
    checkKey(key);
    const full = path.resolve(this.root, area, key);
    if (!full.startsWith(path.resolve(this.root, area) + path.sep)) throw new DomainError("forbidden", "Invalid media key");
    return full;
  }
  async put(key: string, file: string, contentType: string) {
    const dest = this.file(key);
    const sha = sha256File(file);
    if (fs.existsSync(dest)) {
      if (sha256File(dest) === sha) return { key, bytes: fs.statSync(dest).size, sha256: sha, contentType }; // an interrupted earlier attempt already stored the same bytes
      throw new DomainError("permanent", "A different file already exists at this media key; refusing to overwrite");
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.partial-${randomBytes(4).toString("hex")}`;
    fs.copyFileSync(file, tmp);
    fs.renameSync(tmp, dest); // atomic: an interrupted copy never leaves a file at the key
    if (sha256File(dest) !== sha) throw new DomainError("upload_failed", "Stored file does not match its sha-256");
    return { key, bytes: fs.statSync(dest).size, sha256: sha, contentType };
  }
  async read(key: string, range?: string | null) {
    const f = this.file(key);
    if (!fs.existsSync(f)) throw new DomainError("not_found", "Media not found");
    return slice(fs.readFileSync(f), range);
  }
  async publish(key: string, sha256: string, fileName: string): Promise<PublicAsset> {
    const src = this.file(key);
    if (sha256File(src) !== sha256) throw new DomainError("permanent", "The stored render no longer matches the approved sha-256");
    const pkey = `${randomBytes(16).toString("hex")}/${fileName}`;
    const dest = this.file(pkey, "public");
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    if (sha256File(dest) !== sha256) throw new DomainError("upload_failed", "Public copy does not match");
    return { bucket: "public", key: pkey, url: `${this.publicBase.replace(/\/$/, "")}/${pkey}`, bytes: fs.statSync(dest).size };
  }
  async unpublish(_bucket: string, key: string) {
    fs.rmSync(this.file(key, "public"), { force: true });
  }
  /** for the local public route only */
  readPublic(key: string): Uint8Array | null {
    const f = this.file(key, "public");
    return fs.existsSync(f) ? fs.readFileSync(f) : null;
  }
}

// ---------------------------------------------------------------------------------------------------- Supabase Storage

export interface SupabaseStorageOptions {
  /** https://<ref>.supabase.co */
  url: string;
  /** server-side Storage secret key (from AAF_STORAGE_SECRET_KEY). Never sent to a browser. */
  secretKey: string;
  privateBucket: string;
  publicBucket: string;
  /** private bucket for SaaS Demo screenshots (`<ws>/screens/...`): the video bucket only accepts video/mp4 */
  screensBucket?: string;
  fetch?: typeof fetch;
  /** resumable endpoint base; default: the direct storage hostname (<ref>.storage.supabase.co), as Supabase recommends for large files */
  resumableUrl?: string;
}

export class SupabaseMediaStore implements MediaStore {
  readonly backend = "supabase" as const;
  private base: string;
  private f: typeof fetch;
  constructor(private o: SupabaseStorageOptions) {
    if (!/^https:\/\//.test(o.url) && !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(o.url))
      throw new DomainError("not_configured", "Storage URL must be https");
    if (!o.secretKey) throw new DomainError("not_configured", "Storage secret key missing");
    if (o.privateBucket === o.publicBucket) throw new DomainError("not_configured", "The private and public buckets must differ");
    this.base = `${o.url.replace(/\/$/, "")}/storage/v1`;
    this.f = o.fetch ?? fetch;
  }
  private h(extra: Record<string, string> = {}) {
    return { apikey: this.o.secretKey, authorization: `Bearer ${this.o.secretKey}`, ...extra };
  }
  private async call(method: string, p: string, init: { body?: BodyInit; headers?: Record<string, string> } = {}) {
    let r: Response;
    try {
      r = await this.f(`${this.base}${p}`, { method, headers: this.h(init.headers), body: init.body, signal: AbortSignal.timeout(60_000) });
    } catch (e) {
      throw new DomainError("upload_failed", `Storage request failed: ${(e as Error).message}`);
    }
    return r;
  }
  private enc = (key: string) => key.split("/").map(encodeURIComponent).join("/");
  /** screenshots live in their own private bucket (image types); everything else in the video bucket */
  private bucketFor = (key: string) => (/^[^/]+\/screens\//.test(key) ? (this.o.screensBucket ?? "factory-screens") : this.o.privateBucket);

  async put(key: string, file: string, contentType: string): Promise<StoredObject> {
    checkKey(key);
    const bytes = fs.statSync(file).size;
    if (bytes > MAX_RENDER_BYTES)
      throw new DomainError("permanent", `Render is ${(bytes / 1e6).toFixed(1)} MB, above the ${MAX_RENDER_BYTES / 1024 / 1024} MB render limit`);
    const sha = sha256File(file);
    if (bytes > MAX_STANDARD_UPLOAD) await this.putResumable(key, file, bytes, contentType);
    else await this.putStandard(key, file, contentType);
    const back = await this.read(key);
    if (!back.body || back.body.length !== bytes || sha256Buf(back.body) !== sha)
      throw new DomainError("upload_failed", "Uploaded object does not match the rendered file (size or sha-256)");
    return { key, bytes, sha256: sha, contentType };
  }

  private async putStandard(key: string, file: string, contentType: string) {
    const r = await this.call("POST", `/object/${this.bucketFor(key)}/${this.enc(key)}`, {
      body: new Uint8Array(fs.readFileSync(file)),
      headers: { "content-type": contentType, "x-upsert": "false", "cache-control": "no-store" },
    });
    if (!r.ok) {
      const text = await r.text();
      // a retry after an interrupted/unacknowledged upload: accept it only if the stored bytes are exactly ours
      if (!(r.status === 400 || r.status === 409) || !/exist/i.test(text))
        throw new DomainError("upload_failed", `Upload refused (HTTP ${r.status}): ${text.slice(0, 200)}`);
    }
  }

  /** The resumable endpoint's base: the direct storage hostname for hosted projects, the API URL otherwise (local, tests). */
  private tusBase() {
    if (this.o.resumableUrl) return this.o.resumableUrl.replace(/\/$/, "");
    const u = new URL(this.o.url);
    const m = /^([a-z0-9]+)\.supabase\.co$/.exec(u.hostname);
    return m ? `https://${m[1]}.storage.supabase.co/storage/v1` : this.base;
  }

  /**
   * TUS 1.0.0 upload (Supabase "resumable uploads"): create, then PATCH 6 MB chunks. A failed chunk asks the server for
   * its offset (HEAD) and continues from there, so a dropped connection never re-sends or corrupts what already arrived.
   * x-upsert stays false: an existing object is accepted only by the sha-256 read-back in put().
   */
  private async putResumable(key: string, file: string, bytes: number, contentType: string) {
    const b64 = (v: string) => Buffer.from(v).toString("base64");
    const tus = { "tus-resumable": "1.0.0" };
    let created: Response;
    try {
      created = await this.f(`${this.tusBase()}/upload/resumable`, {
        method: "POST",
        headers: this.h({
          ...tus,
          "upload-length": String(bytes),
          "x-upsert": "false",
          "upload-metadata": [
            `bucketName ${b64(this.bucketFor(key))}`,
            `objectName ${b64(key)}`,
            `contentType ${b64(contentType)}`,
            `cacheControl ${b64("no-store")}`,
          ].join(","),
        }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      throw new DomainError("upload_failed", `Resumable upload could not start: ${(e as Error).message}`);
    }
    if (created.status === 409 || ((created.status === 400 || created.status === 412) && /exist/i.test(await created.clone().text())))
      return; // already stored by an earlier attempt: put() verifies the bytes
    const loc = created.headers.get("location");
    if (created.status !== 201 || !loc)
      throw new DomainError("upload_failed", `Resumable upload refused (HTTP ${created.status}): ${(await created.text()).slice(0, 200)}`);
    const url = new URL(loc, `${this.tusBase()}/upload/resumable/`).toString();
    const fd = fs.openSync(file, "r");
    try {
      let offset = 0;
      let failures = 0;
      while (offset < bytes) {
        const len = Math.min(TUS_CHUNK, bytes - offset);
        const chunk = Buffer.alloc(len);
        fs.readSync(fd, chunk, 0, len, offset);
        let ok = false;
        try {
          const r = await this.f(url, {
            method: "PATCH",
            headers: this.h({ ...tus, "upload-offset": String(offset), "content-type": "application/offset+octet-stream" }),
            body: new Uint8Array(chunk),
            signal: AbortSignal.timeout(120_000),
          });
          if (r.status === 204) {
            offset = Number(r.headers.get("upload-offset") ?? offset + len);
            ok = true;
          }
        } catch {
          /* connection dropped: ask the server where we are */
        }
        if (ok) continue;
        if (++failures > 4) throw new DomainError("upload_failed", `Resumable upload stalled at ${offset} of ${bytes} bytes`);
        const head = await this.f(url, { method: "HEAD", headers: this.h(tus), signal: AbortSignal.timeout(30_000) }).catch(() => null);
        const at = Number(head?.headers.get("upload-offset"));
        if (!head || head.status >= 400 || !Number.isFinite(at)) throw new DomainError("upload_failed", "Resumable upload lost (the server no longer knows it)");
        offset = at;
      }
    } finally {
      fs.closeSync(fd);
    }
  }

  async read(key: string, range?: string | null): Promise<RangeRead> {
    checkKey(key);
    const r = await this.call("GET", `/object/authenticated/${this.bucketFor(key)}/${this.enc(key)}`, { headers: range ? { range } : {} });
    if (r.status === 404 || r.status === 400) throw new DomainError("not_found", "Media not found");
    if (r.status === 416) return { status: 416, size: 0, start: 0, end: 0, body: null };
    if (!r.ok) throw new DomainError("upload_failed", `Storage read failed (HTTP ${r.status})`);
    const body = new Uint8Array(await r.arrayBuffer());
    if (r.status === 206) {
      const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(r.headers.get("content-range") ?? "");
      if (m) return { status: 206, start: Number(m[1]), end: Number(m[2]), size: Number(m[3]), body };
    }
    // the store ignored the Range header: slice here (renders are small)
    return slice(body, range);
  }

  async publish(key: string, sha256: string, fileName: string): Promise<PublicAsset> {
    checkKey(key);
    const pkey = `${randomBytes(16).toString("hex")}/${fileName}`;
    const r = await this.call("POST", `/object/copy`, {
      body: JSON.stringify({
        bucketId: this.o.privateBucket,
        sourceKey: key,
        destinationBucket: this.o.publicBucket,
        destinationKey: pkey,
      }),
      headers: { "content-type": "application/json" },
    });
    if (!r.ok)
      throw new DomainError("upload_failed", `Copy to the public bucket failed (HTTP ${r.status}): ${(await r.text()).slice(0, 200)}`);
    const url = `${this.base}/object/public/${this.o.publicBucket}/${this.enc(pkey)}`;
    // verify through the PUBLIC url, without credentials: exactly what the provider will do
    let pub: Response;
    try {
      pub = await this.f(url, { signal: AbortSignal.timeout(60_000) });
    } catch (e) {
      throw new DomainError("upload_failed", `Public copy not reachable: ${(e as Error).message}`);
    }
    const body = new Uint8Array(await pub.arrayBuffer());
    if (!pub.ok || sha256Buf(body) !== sha256) {
      await this.unpublish(this.o.publicBucket, pkey).catch(() => undefined);
      throw new DomainError("upload_failed", `Public copy does not match the approved file (HTTP ${pub.status})`);
    }
    return { bucket: this.o.publicBucket, key: pkey, url, bytes: body.length };
  }

  async unpublish(bucket: string, key: string) {
    if (bucket !== this.o.publicBucket) throw new DomainError("forbidden", "Only public copies can be unpublished");
    checkKey(key);
    const r = await this.call("DELETE", `/object/${bucket}`, {
      body: JSON.stringify({ prefixes: [key] }),
      headers: { "content-type": "application/json" },
    });
    if (!r.ok && r.status !== 404) throw new DomainError("upload_failed", `Delete failed (HTTP ${r.status})`);
  }
}

/** Which store a process uses. Supabase needs all three settings; anything else is the local store. */
export function mediaStoreFrom(c: {
  backend?: string;
  root: string;
  publicBase: string;
  storageUrl?: string;
  secretKey?: string;
  privateBucket?: string;
  publicBucket?: string;
  screensBucket?: string;
}): MediaStore {
  if (c.backend === "supabase") {
    if (!c.storageUrl || !c.secretKey)
      throw new DomainError("not_configured", "AAF_MEDIA_BACKEND=supabase needs the storage URL and secret key");
    return new SupabaseMediaStore({
      url: c.storageUrl,
      secretKey: c.secretKey,
      privateBucket: c.privateBucket || "factory-media",
      publicBucket: c.publicBucket || "factory-publication-assets",
      screensBucket: c.screensBucket || "factory-screens",
    });
  }
  return new LocalMediaStore(c.root, c.publicBase);
}
