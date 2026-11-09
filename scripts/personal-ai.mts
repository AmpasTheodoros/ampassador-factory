/**
 * Personal Claude Code CLI, run by you, on your machine, for one allow-listed task.
 *
 *   pnpm personal-ai content_idea  path/to/input.json
 *   pnpm personal-ai followup_draft path/to/input.json
 *
 * Uses the official `claude` CLI with whatever sign-in it already has. This script never reads or stores credentials,
 * removes variables that would bill an API account instead of your plan, gives the model no tools, and writes the
 * validated result to personal-ai-results/. To bring it into the Company OS, paste that file into Settings > AI runtime.
 * Nothing is sent or published.
 */
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runPersonalTask, PersonalCliError, STRIPPED_ENV } from "../packages/brain/src/personal-cli";

const [task, file] = process.argv.slice(2);
if (!task || !file) {
  console.error("usage: pnpm personal-ai <content_idea|followup_draft> <input.json>");
  process.exit(2);
}
const removed = STRIPPED_ENV.filter((k) => process.env[k]);
if (removed.length) console.error(`Not passed to the CLI (would switch it to API billing or another endpoint): ${removed.join(", ")}`);
try {
  const input = JSON.parse(readFileSync(resolve(file), "utf8"));
  const r = await runPersonalTask(task, input, { env: process.env });
  const dir = resolve("personal-ai-results");
  mkdirSync(dir, { recursive: true });
  const out = join(dir, `${r.createdAt.replace(/[:.]/g, "-")}-${r.task}.json`);
  writeFileSync(out, JSON.stringify(r, null, 2));
  console.log(
    JSON.stringify(
      { ok: true, task: r.task, runtime: r.runtime, model: r.model, latencyMs: r.latencyMs, billing: r.billing.kind, file: out },
      null,
      2,
    ),
  );
  console.log("\n--- draft (review before importing) ---\n");
  const o = r.output as { hook?: string; body: string };
  console.log(o.hook && !o.body.trimStart().startsWith(o.hook.trim()) ? `${o.hook}\n\n${o.body}` : o.body);
} catch (e) {
  const code = e instanceof PersonalCliError ? e.code : "error";
  console.error(JSON.stringify({ ok: false, code, message: (e as Error).message }));
  process.exit(1);
}
