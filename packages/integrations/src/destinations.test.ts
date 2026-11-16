import { describe, it, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { DESTINATIONS, DESTINATION_SPECS, destinationOfNetwork, platformVariant, preferredProvider } from "./destinations";
import { seal, unseal, credentialsKey } from "./native/vault";

describe("the seven publishing destinations", () => {
  it("are exactly the seven found in SimplyClone and AAF code, nothing more", () => {
    expect([...DESTINATIONS].sort()).toEqual(["facebook", "instagram", "linkedin", "threads", "tiktok", "x", "youtube"]);
    expect(destinationOfNetwork("twitter")).toBe("x");
    expect(destinationOfNetwork("pinterest")).toBeUndefined();
  });

  it("route each destination by how far its paths are proven (reads DESTINATION_SPECS.providers)", () => {
    expect(preferredProvider("facebook")).toBe("native"); // live-proven native, no Buffer wiring
    expect(preferredProvider("instagram")).toBe("native"); // live-proven native beats Buffer (tested only)
    expect(preferredProvider("x")).toBe("buffer"); // no native code
    expect(preferredProvider("tiktok")).toBe("buffer");
    expect(preferredProvider("youtube")).toBe("native"); // tested native, Buffer not wired
    // the routing follows the table: change the table, the route changes
    const saved = DESTINATION_SPECS.linkedin.providers;
    DESTINATION_SPECS.linkedin.providers = { buffer: "tested", native: "none" };
    expect(preferredProvider("linkedin")).toBe("buffer");
    DESTINATION_SPECS.linkedin.providers = saved;
  });

  it("build platform variants from the table: hashtag placement, limits, titles, formats; never rewrite the text", () => {
    const text = "We ran our research importer on real data. It dropped 12 of 21 lines.";
    const tags = ["AI", "B2B", "workflow", "research", "evidence", "startups", "ops"];
    const li = platformVariant("linkedin", { text, hashtags: tags, format: "short_video" });
    expect(li.text).toBe(`${text}\n\n#AI #B2B #workflow #research #evidence`);
    expect(li.problems.join(" ")).toMatch(/7 hashtags given, 5 used/);
    const x = platformVariant("x", { text, hashtags: tags, format: "short_video" });
    expect(x.text).toBe(`${text} #AI #B2B`);
    const yt = platformVariant("youtube", { text, hashtags: ["AI", "B2B"], format: "short_video" });
    expect(yt.tags).toEqual(["AI", "B2B"]);
    expect(yt.problems).toContain("YouTube needs a title");
    expect(platformVariant("youtube", { text, title: "x".repeat(101), format: "short_video" }).problems.join(" ")).toMatch(/100 characters/);
    expect(platformVariant("instagram", { text, format: "text" }).problems).toContain("Instagram does not take text posts");
    const long = platformVariant("threads", { text: "y".repeat(501), format: "text" });
    expect(long.text).toHaveLength(501); // not shortened
    expect(long.problems.join(" ")).toMatch(/Threads allows 500 characters/);
    // the limit comes from the table
    const saved = DESTINATION_SPECS.threads.textLimit;
    DESTINATION_SPECS.threads.textLimit = 600;
    expect(platformVariant("threads", { text: "y".repeat(501), format: "text" }).problems).toEqual([]);
    DESTINATION_SPECS.threads.textLimit = saved;
  });
});

describe("sealed credentials", () => {
  const key = randomBytes(32);
  it("round-trip, and refuse a value moved to another row or opened with another key", () => {
    const s = seal(key, { pageToken: "EAAB-secret", userToken: "u" }, "ws1:ch1");
    expect(s).not.toContain("EAAB-secret");
    expect(unseal<{ pageToken: string }>(key, s, "ws1:ch1").pageToken).toBe("EAAB-secret");
    expect(() => unseal(key, s, "ws1:ch2")).toThrow();
    expect(() => unseal(randomBytes(32), s, "ws1:ch1")).toThrow();
  });
  it("need a 32-byte key", () => {
    expect(() => credentialsKey({})).toThrow(/AAF_CREDENTIALS_KEY is not set/);
    expect(() => credentialsKey({ AAF_CREDENTIALS_KEY: Buffer.alloc(16).toString("base64") })).toThrow(/32 bytes/);
    expect(credentialsKey({ AAF_CREDENTIALS_KEY: key.toString("base64") })).toHaveLength(32);
  });
});

describe("redaction (ported safeLogMessage)", () => {
  it("removes URLs, tokens and bearer values from text bound for logs", async () => {
    const { safeLogMessage } = await import("./native/http");
    const out = safeLogMessage("token=EAAB123 failed at https://graph.facebook.com/x?access_token=abc Bearer ya29.secret and ya29.other");
    expect(out).not.toMatch(/EAAB123|access_token=abc|ya29\.secret|ya29\.other/);
    expect(out).toContain("[redacted-url]");
  });
});
