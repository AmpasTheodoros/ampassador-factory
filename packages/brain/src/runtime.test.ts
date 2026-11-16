import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { z } from "zod";
import { Store, openTestHarness, testUsers, type TestHarness } from "@aaf/database";
import { ToolGateway, BUILTIN_TOOLS, R1_ALLOWED_TOOLS } from "@aaf/tools";
import {
  AiSdkProvider,
  ModelRouter,
  TxBudgetLedger,
  importPersonalResult,
  postText,
  approveAndRun,
  editFollowUp,
  type BrainDeps,
} from "./index";
import { runPersonalTask, assertLocalRuntime, cliSchema, STRIPPED_ENV, type Spawner } from "./personal-cli";

let UA = "11111111-0000-4000-8000-00000000000a";
let UB = "22222222-0000-4000-8000-00000000000b";
const UV = "33333333-0000-4000-8000-0000000000cc";
let h: TestHarness;
let WA: string, WB: string;
const asUser = <T>(u: string, fn: (s: Store) => Promise<T>) => h.database.run({ kind: "user", userId: u }, (q) => fn(new Store(q)));
const primary = async (s: Store) => String((await s.listBrands(WA)).find((b) => b["isPrimary"])!["id"]);
const Out = z.object({ answer: z.string() });
const REQ = { system: "s", user: "u", maxOutputTokens: 100 };

function provider(runtime: "api" | "local", state: { calls: number }, fail?: Error) {
  return new AiSdkProvider({
    id: runtime === "api" ? "gateway-draft" : "local-openai-compatible",
    location: runtime === "api" ? "cloud" : "local",
    runtime,
    modelLabel: `${runtime}-model`,
    maxRetries: 0,
    pricing: runtime === "api" ? { eurPerMIn: 10, eurPerMOut: 10, estimated: false } : { eurPerMIn: 0, eurPerMOut: 0, estimated: false },
    model: new MockLanguageModelV4({
      doGenerate: async () => {
        state.calls++;
        if (fail) throw fail;
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ answer: runtime }) }],
          finishReason: { unified: "stop" as const, raw: undefined },
          usage: {
            inputTokens: { total: 1000, noCache: 1000, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 100, text: 100, reasoning: undefined },
          },
          warnings: [],
        };
      },
    }),
  });
}
const router = (s: Store, providers: AiSdkProvider[], localAllowed = true) =>
  new ModelRouter(s, providers, { ledger: new TxBudgetLedger(s.db, 2), localAllowed });
const costRows = (s: Store, ws: string) =>
  s.db.query<{ provider: string; costEur: number }>(
    `select provider, cost_eur::float8 as cost_eur from cost_events where workspace_id=$1`,
    [ws],
  );
const setRuntime = (ws: string, r: string) => h.admin.exec(`update workspaces set ai_runtime='${r}' where id='${ws}'`);

beforeEach(async () => {
  ({ UA, UB } = testUsers({ UA, UB }));
  h = await openTestHarness();
  WA = await asUser(UA, (s) => s.provisionWorkspace("A"));
  WB = await asUser(UB, (s) => s.provisionWorkspace("B"));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await h.close();
});

describe("one runtime per workspace, no silent switching", () => {
  it("API is the default; a configured local model is not used instead", async () => {
    const api = { calls: 0 };
    const local = { calls: 0 };
    await asUser(UA, async (s) => {
      const r = await router(s, [provider("local", local), provider("api", api)]).structured(WA, "draft", "hybrid", REQ, Out);
      expect(r).toMatchObject({ runtime: "api", billing: "api_metered", providerId: "gateway-draft" });
      expect(r.latencyMs).toBeGreaterThanOrEqual(0);
    });
    expect([api.calls, local.calls]).toEqual([1, 0]);
  });
  it("when the selected runtime has no model, the call fails rather than using another runtime", async () => {
    const local = { calls: 0 };
    await asUser(UA, async (s) => {
      await expect(router(s, [provider("local", local)]).structured(WA, "draft", "hybrid", REQ, Out)).rejects.toMatchObject({
        code: "runtime_unavailable",
      });
    });
    expect(local.calls).toBe(0);
  });
  it("when the selected runtime fails, nothing is retried on the other", async () => {
    const api = { calls: 0 };
    const local = { calls: 0 };
    await asUser(UA, async (s) => {
      const e = Object.assign(new Error("down"), { statusCode: 503 });
      await expect(
        router(s, [provider("api", api, e), provider("local", local)]).structured(WA, "draft", "hybrid", REQ, Out),
      ).rejects.toMatchObject({ code: "llm_error" });
    });
    expect([api.calls, local.calls]).toEqual([1, 0]);
  });
  it("local is refused on a hosted deployment, not redirected to the API", async () => {
    await setRuntime(WA, "local");
    const api = { calls: 0 };
    await asUser(UA, async (s) => {
      await expect(
        router(s, [provider("api", api), provider("local", { calls: 0 })], false).structured(WA, "draft", "hybrid", REQ, Out),
      ).rejects.toMatchObject({
        code: "runtime_not_eligible",
      });
    });
    expect(api.calls).toBe(0);
  });
});

describe("cost accounting by runtime and provider", () => {
  it("an API call is reserved and recorded under its provider; a local call holds and records nothing and says so", async () => {
    await asUser(UA, async (s) => {
      await router(s, [provider("api", { calls: 0 })]).structured(WA, "draft", "hybrid", REQ, Out);
      expect(await costRows(s, WA)).toEqual([{ provider: "gateway-draft", costEur: expect.closeTo(0.011, 6) }]);
    });
    await setRuntime(WA, "local");
    await asUser(UA, async (s) => {
      const r = await router(s, [provider("local", { calls: 0 })]).structured(WA, "draft", "hybrid", REQ, Out);
      expect(r).toMatchObject({ runtime: "local", billing: "local_no_charge", costEur: 0, reservedEur: undefined, location: "local" });
      expect(await costRows(s, WA)).toHaveLength(1); // still only the API call
    });
  });
  it("local calls work even when the daily API budget is spent", async () => {
    await setRuntime(WA, "local");
    await asUser(UA, async (s) => {
      const r = new ModelRouter(s, [provider("local", { calls: 0 })], { ledger: new TxBudgetLedger(s.db, 0.000001) });
      await expect(r.structured(WA, "draft", "hybrid", REQ, Out)).resolves.toMatchObject({ runtime: "local" });
    });
  });
});

describe("who may choose the runtime", () => {
  it("only the owner, only in their own workspace", async () => {
    await h.admin.query(`insert into memberships(workspace_id, user_id, role) values ($1, $2, 'admin')`, [WA, UV]);
    expect(await asUser(UV, (s) => s.setAiRuntime(WA, "local"))).toBe(false);
    expect(await asUser(UB, (s) => s.setAiRuntime(WA, "local"))).toBe(false);
    expect(await asUser(UA, (s) => s.setAiRuntime(WA, "local"))).toBe(true);
    expect((await asUser(UA, (s) => s.getWorkspace(WA)))!["aiRuntime"]).toBe("local");
    expect((await asUser(UB, (s) => s.getWorkspace(WB)))!["aiRuntime"]).toBe("api"); // another tenant's choice is untouched
  });
  it("only api or local can be stored", async () => {
    await expect(asUser(UA, (s) => s.setAiRuntime(WA, "claude_cli_personal" as never))).rejects.toThrow();
  });
});

const evidence =
  "R2.1 discards any AI follow-up that cites a record entry that does not exist. A draft that reads as generic outreach is discarded too. Approval only releases the text; nothing is sent.";
const cliOk = (output: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "",
    structured_output: output,
    duration_ms: 4200,
    total_cost_usd: 0.03,
    modelUsage: { "claude-x": {} },
    ...extra,
  });
const goodPost = {
  hook: "My AI drafts cite their sources or get thrown away.",
  body: "R2.1 discards any AI follow-up that cites a record entry that does not exist, and generic outreach too.",
  evidenceUsed: ["R2.1 discards any AI follow-up that cites a record entry that does not exist."],
  claimsToVerify: [],
};

describe("personal Claude CLI", () => {
  const fake =
    (stdout: string, seen?: { args?: string[]; env?: NodeJS.ProcessEnv; input?: string }, timedOut = false): Spawner =>
    async (_cmd, args, o) => {
      if (seen) Object.assign(seen, { args, env: o.env, input: o.input });
      return { code: 0, stdout, stderr: "", timedOut };
    };
  const input = { evidence, channel: "linkedin", format: "text" };

  it("is refused on Vercel and other hosted runtimes before anything is spawned", async () => {
    const spawner = vi.fn();
    for (const k of ["VERCEL", "VERCEL_ENV", "AWS_LAMBDA_FUNCTION_NAME"])
      await expect(runPersonalTask("content_idea", input, { env: { [k]: "1" }, spawner })).rejects.toMatchObject({
        code: "hosted_runtime",
      });
    expect(spawner).not.toHaveBeenCalled();
    expect(() => assertLocalRuntime({})).not.toThrow();
  });
  it("the schema handed to the CLI carries no meta-schema reference (the real CLI rejects it)", async () => {
    const seen: { args?: string[] } = {};
    await runPersonalTask("content_idea", input, { env: {}, spawner: fake(cliOk(goodPost), seen) });
    const sent = JSON.parse(seen.args![seen.args!.indexOf("--json-schema") + 1]!);
    expect(sent.$schema).toBeUndefined();
    expect(sent).toMatchObject({ type: "object", required: expect.arrayContaining(["hook", "body", "evidenceUsed"]) });
    expect(JSON.parse(cliSchema(z.object({ a: z.string() })))).toEqual({
      type: "object",
      properties: { a: { type: "string" } },
      required: ["a"],
      additionalProperties: false,
    });
  });
  it("only allow-listed tasks run", async () => {
    const spawner = vi.fn();
    await expect(runPersonalTask("shell", { cmd: "rm -rf /" }, { env: {}, spawner })).rejects.toMatchObject({ code: "unknown_task" });
    expect(spawner).not.toHaveBeenCalled();
  });
  it("runs the documented JSON mode with no tools and no MCP servers, and never passes API-billing variables", async () => {
    const seen: { args?: string[]; env?: NodeJS.ProcessEnv; input?: string } = {};
    const env = { PATH: "p", ANTHROPIC_API_KEY: "x", ANTHROPIC_BASE_URL: "y", CLAUDE_CODE_USE_BEDROCK: "1" };
    const r = await runPersonalTask("content_idea", input, { env, spawner: fake(cliOk(goodPost), seen) });
    expect(seen.args!.slice(0, 7)).toEqual([
      "-p",
      "--output-format",
      "json",
      "--tools",
      "",
      "--strict-mcp-config",
      "--no-session-persistence",
    ]);
    for (const k of STRIPPED_ENV) expect(seen.env![k]).toBeUndefined();
    expect(seen.env!.PATH).toBe("p");
    expect(seen.input).toContain("<evidence>");
    expect(r).toMatchObject({
      runtime: "claude_cli_personal",
      provider: "claude-code-cli",
      model: "claude-x",
      ok: true,
      latencyMs: 4200,
      billing: { kind: "personal_subscription", reportedUsd: 0.03 },
    });
  });
  it.each([
    ["a timeout", fake("", undefined, true), "timeout"],
    ["a CLI error", fake(JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true })), "cli_error"],
    ["output that is not JSON", fake("not json"), "invalid_output"],
    ["output off schema", fake(cliOk({ nope: true })), "invalid_output"],
    ["evidence the owner never wrote", fake(cliOk({ ...goodPost, evidenceUsed: ["Saved a client 40 hours a week."] })), "rejected_output"],
    ["a link", fake(cliOk({ ...goodPost, body: goodPost.body + " https://example.org" })), "rejected_output"],
  ])("%s is refused and nothing is written", async (_n, spawner, code) => {
    await expect(runPersonalTask("content_idea", input, { env: {}, spawner })).rejects.toMatchObject({ code });
  });
});

describe("importing a personal CLI result", () => {
  it("a hook the model repeated as the body's first line appears once", () => {
    expect(postText({ hook: "Hook line.", body: "Hook line.\n\nRest." })).toBe("Hook line.\n\nRest.");
    expect(postText({ hook: "Hook line.", body: "Rest." })).toBe("Hook line.\n\nRest.");
  });
  const deps = (s: Store): BrainDeps => ({
    store: s,
    gateway: new ToolGateway(s, BUILTIN_TOOLS, { sleep: async () => {}, allowedTools: R1_ALLOWED_TOOLS }),
    ownerName: "Theo",
  });
  const result = async () =>
    JSON.stringify(
      await runPersonalTask(
        "content_idea",
        { evidence, channel: "linkedin", format: "text" },
        { env: {}, spawner: async () => ({ code: 0, stdout: cliOk(goodPost), stderr: "", timedOut: false }) },
      ),
    );

  it("becomes a copy-only proposal with its runtime and billing; approving publishes nothing", async () => {
    const text = await result();
    const f = vi.fn();
    await asUser(UA, async (s) => {
      const id = await importPersonalResult(deps(s), WA, { id: UA, role: "owner" }, text, await primary(s));
      const a = (await s.getApproval(WA, id))!;
      expect(a["toolId"]).toBe("content.prepare_post");
      expect(a["sourceContext"]).toMatchObject({
        kind: "content_post",
        delivery: "copy_only",
        billing: { kind: "personal_subscription" },
        model: { runtime: "claude_cli_personal" },
      });
      vi.stubGlobal("fetch", f);
      const r = await approveAndRun(deps(s), WA, id, { id: UA, role: "owner" });
      expect(r.ok).toBe(true);
      expect((await s.listReceipts(WA, id)).find((x) => x["ok"])!["result"]).toMatchObject({ delivered: false });
      expect((await s.listTasks(WA, "open"))[0]!["title"]).toMatch(/Publish the approved linkedin post yourself/);
    });
    expect(f).not.toHaveBeenCalled();
  });
  it("a post can be edited before approval: a new proposal with the edited text, the old one rejected, marked as edited", async () => {
    const text = await result();
    await asUser(UA, async (s) => {
      const first = await importPersonalResult(deps(s), WA, { id: UA, role: "owner" }, text, await primary(s));
      const second = await editFollowUp(deps(s), WA, first, { id: UA, role: "owner" }, "My own wording of the post.");
      expect((await s.getApproval(WA, first))!["status"]).toBe("rejected");
      const b = (await s.getApproval(WA, second))!;
      expect(b["toolId"]).toBe("content.prepare_post");
      expect(b["payload"]).toEqual({ channel: "linkedin", format: "text", text: "My own wording of the post." });
      expect(b["sourceContext"]).toMatchObject({ draftSource: "llm_edited", editedFrom: first, delivery: "copy_only" });
      await expect(editFollowUp(deps(s), WA, second, { id: UA, role: "viewer" }, "x")).rejects.toThrow();
    });
  });
  it("an edited file is validated again and refused when its evidence no longer matches", async () => {
    const j = JSON.parse(await result());
    j.output.evidenceUsed = ["Cut costs by 30% for a client."];
    await asUser(UA, async (s) => {
      await expect(importPersonalResult(deps(s), WA, { id: UA, role: "owner" }, JSON.stringify(j), await primary(s))).rejects.toMatchObject(
        {
          code: "invalid_import",
        },
      );
      await expect(importPersonalResult(deps(s), WA, { id: UA, role: "owner" }, "{}")).rejects.toMatchObject({ code: "invalid_import" });
    });
  });
  it("a post is never imported without the brand it is for", async () => {
    const text = await result();
    await asUser(UA, async (s) => {
      await expect(importPersonalResult(deps(s), WA, { id: UA, role: "owner" }, text)).rejects.toThrow(/Choose the brand/);
      const id = await importPersonalResult(deps(s), WA, { id: UA, role: "owner" }, text, await primary(s));
      expect((await s.getApproval(WA, id))!["brandId"]).toBe(await primary(s));
    });
  });
  it("a member or viewer cannot import", async () => {
    const text = await result();
    await asUser(UA, async (s) => {
      await expect(importPersonalResult(deps(s), WA, { id: UA, role: "viewer" }, text, await primary(s))).rejects.toMatchObject({
        code: "forbidden",
      });
    });
  });
});
