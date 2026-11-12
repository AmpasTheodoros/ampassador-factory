import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { checkVideoForNetwork, checkDeliveryUrl, VIDEO_RULES } from "./video-rules";

const ok = { bytes: 9_683_561, durationSec: 29.2, width: 1080, height: 1920, fps: 30, videoCodec: "h264", audioCodec: "aac" };

describe("video rules per network (Buffer Help Center values only)", () => {
  it("a 29 s 1080x1920 H.264 render fits every listed network", () => {
    for (const n of Object.keys(VIDEO_RULES)) expect(checkVideoForNetwork(n, ok), n).toEqual([]);
  });
  it("refuses what Buffer documents as refused", () => {
    expect(checkVideoForNetwork("twitter", { ...ok, durationSec: 150 })).toEqual(["X accepts at most 140 s (this is 150.0 s)"]);
    expect(checkVideoForNetwork("x", { ...ok, durationSec: 150 })[0]).toMatch(/X accepts at most 140 s/);
    expect(checkVideoForNetwork("facebook", { ...ok, durationSec: 95 })[0]).toMatch(/at most 90 s/);
    expect(checkVideoForNetwork("youtube", { ...ok, width: 1920, height: 1080 })[0]).toMatch(/aspect ratio of 1:1 or 9:16/);
    expect(checkVideoForNetwork("instagram", { ...ok, bytes: 301 * 1024 * 1024 })[0]).toMatch(/up to 300 MB/);
    expect(checkVideoForNetwork("tiktok", { ...ok, durationSec: 2 })[0]).toMatch(/at least 3 s/);
    expect(checkVideoForNetwork("linkedin", { ...ok, videoCodec: "hevc" })[0]).toMatch(/H\.264/);
  });
  it("an unknown network gets only the codec check (nothing guessed)", () => {
    expect(checkVideoForNetwork("threads", { ...ok, durationSec: 9999 })).toEqual([]);
  });
});

describe("delivery URL check (as Buffer fetches: no credentials, no redirect)", () => {
  let srv: http.Server | undefined;
  afterEach(() => srv?.close());
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(5000)]);
  async function serve(h: http.RequestListener) {
    srv = http.createServer(h);
    await new Promise<void>((r) => srv!.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(srv!.address() as AddressInfo).port}`;
  }
  it("accepts a direct video/mp4 with the right size, and sends no authorization", async () => {
    let auth: string | undefined;
    const base = await serve((req, res) => {
      auth = req.headers.authorization;
      res.writeHead(206, { "content-type": "video/mp4", "content-range": `bytes 0-1023/${mp4.length}` });
      res.end(mp4.subarray(0, 1024));
    });
    expect(await checkDeliveryUrl(`${base}/v.mp4`, { bytes: mp4.length }, { allowHttpLocal: true })).toEqual([]);
    expect(auth).toBeUndefined();
  });
  it("flags redirects, wrong type, wrong size, http and signed URLs", async () => {
    const base = await serve((req, res) => {
      if (req.url === "/r") {
        res.writeHead(302, { location: "/v" });
        return res.end();
      }
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": 10 });
      res.end(Buffer.alloc(10));
    });
    expect((await checkDeliveryUrl(`${base}/r`, { bytes: 10 }, { allowHttpLocal: true }))[0]).toMatch(/redirects/);
    const p = await checkDeliveryUrl(`${base}/v`, { bytes: 99 }, { allowHttpLocal: true });
    expect(p.join("|")).toMatch(/not video\/mp4/);
    expect(p.join("|")).toMatch(/serves 10 bytes/);
    expect(p.join("|")).toMatch(/does not start like an MP4/);
    expect((await checkDeliveryUrl(`${base}/v`, { bytes: 10 }))[0]).toMatch(/HTTPS/);
    expect((await checkDeliveryUrl(`${base}/v?token=abc`, { bytes: 10 }, { allowHttpLocal: true })).join("|")).toMatch(/expiring signature/);
  });
});
