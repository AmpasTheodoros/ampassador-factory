/**
 * Runs the live Supabase Auth suites against a local production build wired to the dedicated STAGING project.
 *
 *   pnpm --filter @aaf/command-center build
 *   pnpm --filter @aaf/command-center e2e:staging:live            (sign-in, sign-out, revocation, isolation, viewer)
 *   pnpm --filter @aaf/command-center e2e:staging:live --expiry   (genuine session expiry: waits out the real access-token lifetime)
 *
 * Reads the root .env. SUPABASE_SECRET_KEY and DATABASE_ADMIN_URL stay in THIS process: the app and Playwright are started from explicit
 * allow-lists, so neither inherits them. The app connects only as aaf_app and receives only the publishable key.
 * Test users are created through the Auth Admin API, kept in memory only, and never printed.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { openStagingHarness, Store } from "@aaf/database";
import { assertAuthTarget, provisionUsers } from "../../../packages/database/scripts/staging-auth-users.mjs";
import { checkTarget } from "../../../packages/database/scripts/staging-preflight.mjs";

process.loadEnvFile(resolve(import.meta.dirname, "../../../.env"));
const expiry = process.argv.includes("--expiry");
const PORT = 3211;
const appDir = resolve(import.meta.dirname, "..");
const e = process.env as Record<string, string | undefined>;
const required = (k: string) => {
  if (!e[k]) throw new Error(`${k} is required (name only shown)`);
  return e[k]!;
};

const ref = required("AAF_STAGING_REF");
const supabaseUrl = required("SUPABASE_URL").replace(/\/$/, "");
const publishable = required("SUPABASE_PUBLISHABLE_KEY");
const secret = required("SUPABASE_SECRET_KEY");
const adminUrl = required("DATABASE_ADMIN_URL");
const poolerHost = required("AAF_STAGING_POOLER_HOST");
assertAuthTarget({ ref, url: supabaseUrl, key: secret });
if (!publishable.startsWith("sb_publishable_")) throw new Error("SUPABASE_PUBLISHABLE_KEY is not a publishable key");
const targetProblems = checkTarget(adminUrl, ref);
if (targetProblems.length) throw new Error(`refusing: ${targetProblems.join("; ")}`);

const ca = readFileSync(resolve(import.meta.dirname, "../../..", required("AAF_SSL_CA_FILE")), "utf8");
const appPassword = readFileSync(e.AAF_APP_PASSWORD_FILE ?? join(homedir(), ".aaf-staging", "aaf_app.password"), "utf8").trim();
const appUrl = `postgresql://aaf_app.${ref}:${encodeURIComponent(appPassword)}@${poolerHost}:6543/postgres`;

const made: Record<string, { email: string; password: string; id: string }> = await provisionUsers({
  ref,
  key: secret,
  url: supabaseUrl,
  kinds: expiry ? ["expiry"] : ["a", "b", "viewer"],
});

const secrets = [secret, adminUrl, appUrl, appPassword, ...Object.values(made).map((u) => u.password)];
const scrub = (b: Buffer) => secrets.reduce((s, x) => s.split(x).join("<redacted>"), b.toString());
const system = Object.fromEntries(
  [
    "PATH",
    "Path",
    "SystemRoot",
    "SYSTEMROOT",
    "windir",
    "ComSpec",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "PLAYWRIGHT_BROWSERS_PATH",
  ]
    .filter((k) => e[k])
    .map((k) => [k, e[k]!]),
);
const pipe = (p: ChildProcess) => {
  p.stdout?.on("data", (d: Buffer) => process.stdout.write(scrub(d)));
  p.stderr?.on("data", (d: Buffer) => process.stderr.write(scrub(d)));
};

if (!expiry) {
  // The viewer must belong to A's workspace before their first request; memberships are writable only by the owner connection.
  Object.assign(process.env, {
    AAF_STAGING_ADMIN_URL: adminUrl,
    AAF_STAGING_APP_URL: appUrl,
    AAF_STAGING_EXPECT_HOST: ref,
    AAF_STAGING_ACK: "data-will-be-added",
    AAF_STAGING_MIGRATIONS: "external",
    AAF_STAGING_SSL_CA: ca,
  });
  const h = await openStagingHarness({ poolMax: 1 });
  try {
    const ws = await h.database.run({ kind: "user", userId: made.a!.id }, (q) =>
      new Store(q).provisionWorkspace(e.AAF_OWNER_NAME ?? "Theodoros"),
    );
    await h.admin.query(`insert into memberships(workspace_id, user_id, role) values ($1, $2, 'viewer')`, [ws, made.viewer!.id]);
  } finally {
    await h.close();
  }
}

const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT)], {
  cwd: appDir,
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...system,
    NODE_ENV: "production",
    DATABASE_URL: appUrl,
    DATABASE_SSL_CA: ca,
    NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publishable,
    AAF_APP_ORIGIN: `http://localhost:${PORT}`,
  },
});
pipe(app);

let code = 1;
try {
  const base = `http://localhost:${PORT}`;
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    up = await fetch(`${base}/api/health`).then(
      (r) => r.ok,
      () => false,
    );
  }
  if (!up) throw new Error("the app did not start");
  const users = expiry
    ? { STAGING_EXPIRY_EMAIL: made.expiry!.email, STAGING_EXPIRY_PASSWORD: made.expiry!.password }
    : {
        STAGING_USER_A_EMAIL: made.a!.email,
        STAGING_USER_A_PASSWORD: made.a!.password,
        STAGING_USER_B_EMAIL: made.b!.email,
        STAGING_USER_B_PASSWORD: made.b!.password,
        STAGING_VIEWER_EMAIL: made.viewer!.email,
        STAGING_VIEWER_PASSWORD: made.viewer!.password,
      };
  const spec = expiry ? "e2e/supabase-staging-expiry.spec.ts" : "e2e/supabase-staging.spec.ts";
  code = await new Promise<number>((done) => {
    const p = spawn(process.execPath, ["node_modules/@playwright/test/cli.js", "test", "--config", "playwright.staging.config.ts", spec], {
      cwd: appDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...system, STAGING_BASE_URL: base, STAGING_SUPABASE_URL: supabaseUrl, STAGING_PUBLISHABLE_KEY: publishable, ...users },
    });
    pipe(p);
    p.on("close", (c) => done(c ?? 1));
  });
} finally {
  app.kill();
  // failure snapshots record form fields, including test passwords
  rmSync(join(appDir, "test-results"), { recursive: true, force: true });
}
process.exit(code);
