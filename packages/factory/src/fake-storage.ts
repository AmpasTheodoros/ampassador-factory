import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Test double for Supabase Storage's REST surface as used by SupabaseMediaStore (storage-js shapes). Private buckets need
 * the secret key; public buckets serve /object/public/ without credentials. For tests only.
 */
export interface FakeStorage {
  url: string;
  objects: Map<string, { body: Buffer; type: string }>;
  /** the next upload stores the object but drops the connection before answering */
  dropNextUploadAnswer: boolean;
  /** ignore Range headers (some stores do) */
  ignoreRange: boolean;
  requests: { method: string; path: string; auth: boolean }[];
  close(): Promise<void>;
}

export async function startFakeStorage(opts: {
  secretKey: string;
  publicBuckets: string[];
  privateBuckets: string[];
}): Promise<FakeStorage> {
  const objects = new Map<string, { body: Buffer; type: string }>();
  const st = { dropNextUploadAnswer: false, ignoreRange: false } as Pick<FakeStorage, "dropNextUploadAnswer" | "ignoreRange">;
  const requests: FakeStorage["requests"] = [];
  const known = new Set([...opts.publicBuckets, ...opts.privateBuckets]);
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const u = new URL(req.url!, "http://x");
    const p = decodeURIComponent(u.pathname.replace(/^\/storage\/v1/, ""));
    const auth = req.headers.authorization === `Bearer ${opts.secretKey}` && req.headers.apikey === opts.secretKey;
    requests.push({ method: req.method!, path: p, auth });
    const json = (status: number, j: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(j));
    };
    const send = (o: { body: Buffer; type: string }) => {
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
      if (m && !st.ignoreRange && (m[1] || m[2])) {
        const size = o.body.length;
        const start = m[1] ? Number(m[1]) : size - Number(m[2]);
        const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
        if (start >= size) return json(416, { error: "range" });
        res.writeHead(206, { "content-type": o.type, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
        return res.end(o.body.subarray(start, end + 1));
      }
      res.writeHead(200, { "content-type": o.type, "content-length": o.body.length });
      res.end(o.body);
    };
    let m: RegExpExecArray | null;
    if (req.method === "GET" && (m = /^\/object\/public\/([^/]+)\/(.+)$/.exec(p))) {
      if (!opts.publicBuckets.includes(m[1]!)) return json(400, { error: "not public" });
      const o = objects.get(`${m[1]}/${m[2]}`);
      return o ? send(o) : json(400, { statusCode: "404", error: "not_found", message: "Object not found" });
    }
    if (!auth) return json(403, { error: "Unauthorized" });
    if (req.method === "GET" && (m = /^\/object\/authenticated\/([^/]+)\/(.+)$/.exec(p))) {
      const o = objects.get(`${m[1]}/${m[2]}`);
      return o ? send(o) : json(400, { statusCode: "404", error: "not_found", message: "Object not found" });
    }
    if (req.method === "POST" && p === "/object/copy") {
      const b = JSON.parse(body.toString()) as { bucketId: string; sourceKey: string; destinationBucket?: string; destinationKey: string };
      const src = objects.get(`${b.bucketId}/${b.sourceKey}`);
      const dk = `${b.destinationBucket ?? b.bucketId}/${b.destinationKey}`;
      if (!src) return json(400, { error: "not_found" });
      if (objects.has(dk)) return json(400, { statusCode: "409", error: "Duplicate", message: "The resource already exists" });
      objects.set(dk, { ...src });
      return json(200, { Key: dk });
    }
    if (req.method === "POST" && (m = /^\/object\/([^/]+)\/(.+)$/.exec(p))) {
      if (!known.has(m[1]!)) return json(400, { error: "Bucket not found" });
      const k = `${m[1]}/${m[2]}`;
      if (objects.has(k) && req.headers["x-upsert"] !== "true")
        return json(400, { statusCode: "409", error: "Duplicate", message: "The resource already exists" });
      objects.set(k, { body, type: String(req.headers["content-type"] ?? "application/octet-stream") });
      if (st.dropNextUploadAnswer) {
        st.dropNextUploadAnswer = false;
        return req.socket.destroy();
      }
      return json(200, { Key: k });
    }
    if (req.method === "DELETE" && (m = /^\/object\/([^/]+)$/.exec(p))) {
      const b = JSON.parse(body.toString()) as { prefixes: string[] };
      for (const k of b.prefixes) objects.delete(`${m[1]}/${k}`);
      return json(200, []);
    }
    json(404, { error: "unknown route" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const fake = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    objects,
    requests,
    get dropNextUploadAnswer() {
      return st.dropNextUploadAnswer;
    },
    set dropNextUploadAnswer(v: boolean) {
      st.dropNextUploadAnswer = v;
    },
    get ignoreRange() {
      return st.ignoreRange;
    },
    set ignoreRange(v: boolean) {
      st.ignoreRange = v;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
  return fake;
}
