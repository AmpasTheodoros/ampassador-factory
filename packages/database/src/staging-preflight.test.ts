import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net from "node:net";
import tls from "node:tls";
// @ts-expect-error plain .mjs script, no declaration file
import { inspectCaPem, checkTarget, probeTls, normFp, prettyFp, compareMigrations } from "../scripts/staging-preflight.mjs";

/** Self-signed certificates made with openssl for the test only; nothing here touches a real database. */
let dir: string;
const mk = (name: string, extra: string[] = []) => {
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-days",
      "2",
      "-subj",
      `/CN=${name}`,
      "-addext",
      "subjectAltName=DNS:localhost",
      ...extra,
      "-keyout",
      join(dir, `${name}.key`),
      "-out",
      join(dir, `${name}.pem`),
    ],
    { stdio: "ignore" },
  );
  return { pem: readFileSync(join(dir, `${name}.pem`), "utf8"), key: readFileSync(join(dir, `${name}.key`), "utf8") };
};
let good: { pem: string; key: string }, other: { pem: string; key: string }, leafOnly: { pem: string; key: string };
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "aaf-pf-"));
  good = mk("good-root", ["-addext", "basicConstraints=critical,CA:TRUE"]);
  other = mk("other-root", ["-addext", "basicConstraints=critical,CA:TRUE"]);
  leafOnly = mk("not-a-ca", ["-addext", "basicConstraints=critical,CA:FALSE"]);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("inspectCaPem", () => {
  it("accepts a single self-signed CA and reports its fingerprint", () => {
    const r = inspectCaPem(good.pem);
    expect(r.problems).toEqual([]);
    expect(r.fp).toMatch(/^[0-9A-F]{64}$/);
  });
  it("rejects a mismatching expected fingerprint, a non-CA, an empty file, and a bundle of two certificates", () => {
    expect(inspectCaPem(good.pem, prettyFp(inspectCaPem(other.pem).fp!)).problems.join()).toMatch(/does not match/);
    expect(inspectCaPem(good.pem, prettyFp(inspectCaPem(good.pem).fp!)).problems).toEqual([]); // colon form of the same fingerprint
    expect(inspectCaPem(leafOnly.pem).problems.join()).toMatch(/not a CA/);
    expect(inspectCaPem("nothing").problems.join()).toMatch(/exactly one certificate/);
    expect(inspectCaPem(good.pem + other.pem).problems.join()).toMatch(/exactly one certificate/);
  });
  it("normalises fingerprints written with or without colons and in any case", () => {
    expect(normFp("80:70:25:ad")).toBe("807025AD");
    expect(prettyFp("807025ad")).toBe("80:70:25:AD");
  });
});

describe("checkTarget (the owner URL must point at exactly the named project's session pooler)", () => {
  const ref = "abcdefghijklmnopqrst";
  const ok = `postgresql://postgres.${ref}:pw@aws-0-us-east-1.pooler.supabase.com:5432/postgres`;
  it("accepts the owner on the session pooler", () => expect(checkTarget(ok, ref)).toEqual([]));
  it("rejects another project's user, the transaction pooler, a direct/other host, a non-owner and a bad ref", () => {
    expect(checkTarget(ok.replace(`postgres.${ref}`, "postgres.zzzzzzzzzzzzzzzzzzzz"), ref).join()).toMatch(/user must be/);
    expect(checkTarget(ok.replace(":5432", ":6543"), ref).join()).toMatch(/port must be 5432/);
    expect(checkTarget(ok.replace("aws-0-us-east-1.pooler.supabase.com", "db.example.com"), ref).join()).toMatch(
      /not a Supabase shared pooler/,
    );
    expect(checkTarget(ok.replace(`postgres.${ref}`, `aaf_app.${ref}`), ref).join()).toMatch(/user must be/);
    expect(checkTarget(ok, "short").join()).toMatch(/20-letter/);
    expect(checkTarget("not a url", ref)).toEqual(["DATABASE_ADMIN_URL is not a valid URL"]);
  });
  it("never echoes the URL or the password in its messages", () => {
    expect(checkTarget(ok.replace(`postgres.${ref}`, "postgres.zzzzzzzzzzzzzzzzzzzz"), ref).join()).not.toContain("pw");
  });
});

describe("probeTls against a server that speaks the Postgres SSLRequest handshake", () => {
  let server: net.Server, port: number;
  beforeAll(async () => {
    server = net.createServer((sock) => {
      sock.once("data", () => {
        sock.write("S");
        const t = new tls.TLSSocket(sock, { isServer: true, key: good.key, cert: good.pem });
        t.on("error", () => {});
      });
      sock.on("error", () => {});
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as net.AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("verifies with the right CA and reports that the presented root is that CA", async () => {
    const r = await probeTls("localhost", port, good.pem);
    expect(r.verified).toBe(true);
    expect(r.rootFp).toBe(inspectCaPem(good.pem).fp);
  });
  it("FAILS with a different CA (verification really is on)", async () => {
    const r = await probeTls("localhost", port, other.pem);
    expect(r.verified).toBe(false);
  });
  it("FAILS on a host name that the certificate does not cover", async () => {
    const r = await probeTls("127.0.0.1", port, good.pem); // SAN covers DNS:localhost only
    expect(r.verified).toBe(false);
  });
});

describe("compareMigrations (--existing preflight)", () => {
  const local = [
    { name: "0001.sql", sum: "a" },
    { name: "0002.sql", sum: "b" },
  ];
  it("accepts a fully applied database, whatever data it holds", () => {
    const applied = local.map((m) => ({ name: m.name, checksum: m.sum }));
    expect(compareMigrations(local, applied)).toEqual({ problems: [], pending: [] });
  });
  it("rejects a changed or unknown migration", () => {
    expect(compareMigrations(local, [{ name: "0001.sql", checksum: "x" }], ["0002.sql"]).problems).toHaveLength(1);
    expect(
      compareMigrations(local, [...local.map((m) => ({ name: m.name, checksum: m.sum })), { name: "9.sql", checksum: "z" }]).problems,
    ).toHaveLength(1);
  });
  it("allows only the pending migrations that were named", () => {
    const applied = [{ name: "0001.sql", checksum: "a" }];
    expect(compareMigrations(local, applied, ["0002.sql"])).toEqual({ problems: [], pending: ["0002.sql"] });
    expect(compareMigrations(local, applied).problems).toHaveLength(1);
  });
});
