/**
 * Hosted Cinematic 3D check: the deployed Preview + the render worker on THIS machine + staging Supabase.
 *
 *   pnpm --filter @aaf/command-center exec tsx e2e/run-staging-cinematic.mts
 *
 * Reads the root .env (AAF_ENV_FILE overrides the path), ~/.aaf-staging/aaf_app.password and
 * ~/.aaf-staging/vercel-bypass.secret, and needs STAGING_BASE_URL (the Preview URL) in the environment or in
 * ~/.aaf-staging/owner-login.txt (its "Preview:" line only). Creates synthetic users A and B through the Auth Admin API
 * (kept in memory, never printed), gives A a workspace, starts the render worker from this checkout pinned to that
 * workspace (aaf_app over the pooler, Storage via the secret key), and runs e2e/supabase-staging-cinematic.spec.ts.
 * Secrets stay in this process: the worker and Playwright get explicit allow-lists, and all output is scrubbed.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, rmSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { openStagingHarness, Store } from "@aaf/database";
import { assertAuthTarget, provisionUsers } from "../../../packages/database/scripts/staging-auth-users.mjs";
import { checkTarget } from "../../../packages/database/scripts/staging-preflight.mjs";

const root = resolve(import.meta.dirname, "../../..");
const envFile = process.env.AAF_ENV_FILE ?? join(root, ".env");
process.loadEnvFile(envFile);
const e = process.env as Record<string, string | undefined>;
const required = (k: string) => {
  if (!e[k]) throw new Error(`${k} is required (name only shown)`);
  return e[k]!;
};
const home = join(homedir(), ".aaf-staging");
const ref = required("AAF_STAGING_REF");
const supabaseUrl = required("SUPABASE_URL").replace(/\/$/, "");
const secret = required("SUPABASE_SECRET_KEY");
const adminUrl = required("DATABASE_ADMIN_URL");
const poolerHost = required("AAF_STAGING_POOLER_HOST");
assertAuthTarget({ ref, url: supabaseUrl, key: secret });
const problems = checkTarget(adminUrl, ref);
if (problems.length) throw new Error(`refusing: ${problems.join("; ")}`);
const caFile = resolve(envFile, "..", required("AAF_SSL_CA_FILE"));
const ca = readFileSync(caFile, "utf8");
const appPassword = readFileSync(join(home, "aaf_app.password"), "utf8").trim();
const appUrl = `postgresql://aaf_app.${ref}:${encodeURIComponent(appPassword)}@${poolerHost}:6543/postgres`;
const bypass = existsSync(join(home, "vercel-bypass.secret")) ? readFileSync(join(home, "vercel-bypass.secret"), "utf8").trim() : "";
const base = (e.STAGING_BASE_URL ?? /^Preview:\s*(\S+)/m.exec(readFileSync(join(home, "owner-login.txt"), "utf8"))?.[1] ?? "").replace(
  /\/$/,
  "",
);
if (!/^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(base)) throw new Error("STAGING_BASE_URL must be the Vercel Preview URL");

const made: Record<string, { email: string; password: string; id: string }> = await provisionUsers({
  ref,
  key: secret,
  url: supabaseUrl,
  kinds: ["a", "b"],
});
const secrets = [secret, adminUrl, appUrl, appPassword, bypass, ...Object.values(made).map((u) => u.password)].filter(Boolean);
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
const out = (tag: string) => (d: Buffer) => process.stdout.write(scrub(d).replace(/^/gm, tag));
const pipe = (p: ChildProcess, tag: string) => {
  p.stdout?.on("data", out(tag));
  p.stderr?.on("data", out(tag));
};

Object.assign(process.env, {
  AAF_STAGING_ADMIN_URL: adminUrl,
  AAF_STAGING_APP_URL: appUrl,
  AAF_STAGING_EXPECT_HOST: ref,
  AAF_STAGING_ACK: "data-will-be-added",
  AAF_STAGING_MIGRATIONS: "external",
  AAF_STAGING_SSL_CA: ca,
});
const h = await openStagingHarness({ poolMax: 1 });
let ws: string;
try {
  ws = await h.database.run({ kind: "user", userId: made.a!.id }, (q) => new Store(q).provisionWorkspace("Cinematic check"));
} finally {
  await h.close();
}
process.stdout.write(`workspace for synthetic user A: ${ws}\n`);

// the render worker from THIS checkout, pinned to A's workspace
const worker = spawn(process.execPath, [join(root, "packages/database/node_modules/tsx/dist/cli.mjs"), "src/render-worker.ts"], {
  cwd: join(root, "packages/jobs"),
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...system,
    DATABASE_URL: appUrl,
    DATABASE_SSL_CA: ca,
    AAF_RENDER_WORKSPACE_ID: ws,
    AAF_MEDIA_BACKEND: "supabase",
    AAF_STORAGE_URL: supabaseUrl,
    AAF_STORAGE_SECRET_KEY: secret,
    AAF_MEDIA_DIR: join(home, "render-scratch"),
    AAF_RELEASE: e.AAF_RELEASE ?? "cinematic-check",
  },
});
let workerLog = "";
worker.stdout!.on("data", (d: Buffer) => (workerLog += scrub(d)));
pipe(worker, "[worker] ");
const up = await new Promise<string>((ok, fail) => {
  const t = setTimeout(() => fail(new Error("worker did not report its renderers in 90 s")), 90_000);
  const iv = setInterval(() => {
    const m = /renderers (\S+)/.exec(workerLog);
    if (m) {
      clearTimeout(t);
      clearInterval(iv);
      ok(m[1]!);
    }
  }, 500);
  worker.once("exit", (c) => fail(new Error(`worker exited (${c})`)));
});
if (!up.split(",").includes("three_cinematic")) {
  worker.kill();
  throw new Error(`worker does not advertise three_cinematic (renderers ${up})`);
}

let code = 1;
try {
  code = await new Promise<number>((done) => {
    const p = spawn(
      process.execPath,
      [
        "node_modules/@playwright/test/cli.js",
        "test",
        "--config",
        "playwright.staging.config.ts",
        "e2e/supabase-staging-cinematic.spec.ts",
        "--reporter=line",
      ],
      {
        cwd: resolve(import.meta.dirname, ".."),
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...system,
          STAGING_BASE_URL: base,
          STAGING_BYPASS_SECRET: bypass,
          STAGING_RENDER_WORKER: "1",
          STAGING_USER_A_EMAIL: made.a!.email,
          STAGING_USER_A_PASSWORD: made.a!.password,
          STAGING_USER_B_EMAIL: made.b!.email,
          STAGING_USER_B_PASSWORD: made.b!.password,
        },
      },
    );
    pipe(p, "");
    p.on("close", (c) => done(c ?? 1));
  });
} finally {
  // stop the worker cleanly so its presence row says "stopping"
  worker.kill("SIGINT");
  await new Promise((r) => setTimeout(r, 8000));
  if (worker.exitCode === null) worker.kill();
  // failure snapshots record form fields, including test passwords
  rmSync(resolve(import.meta.dirname, "../test-results"), { recursive: true, force: true });
}
process.exit(code);
