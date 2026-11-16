import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Store, openTestHarness, testUsers, type TestHarness } from "@aaf/database";
import { MockPublisher } from "@aaf/integrations";
import { FactoryStore, ResearchStore, ScriptContent, createScript } from "@aaf/factory";
import { buildBrainDeps, recordChannels, requestScheduling, assignChannelBrand } from "./index";

/**
 * Brands (migration 0015): one workspace, two brands, and no way for one brand's content to reach the other brand's
 * accounts: refused by the scheduling code with a clear message and, underneath, by the database itself.
 */
let UA = "11111111-0000-4000-8000-0000000000aa";
let UB = "22222222-0000-4000-8000-0000000000bb";
let h: TestHarness;
let WA: string;
let WB: string;
let mock: MockPublisher;
const NOW = Date.parse("2026-11-12T10:00:00Z");
const owner = (u: string) => ({ id: u, role: "owner" });
const asUser = <T>(u: string, fn: (s: Store) => Promise<T>) => h.database.run({ kind: "user", userId: u }, (q) => fn(new Store(q)));
const deps = (s: Store) => buildBrainDeps(s, { AAF_OWNER_NAME: "Theo" }, undefined, undefined, undefined, mock).deps;
const brands = (ws: string, u: string) => asUser(u, (s) => s.listBrands(ws));
const brandId = async (ws: string, u: string, slug: string) => String((await brands(ws, u)).find((b) => b["slug"] === slug)!["id"]);

/** a released X post written for one brand (the brand travels in the approval's context) */
async function postFor(ws: string, u: string, brand: string, text: string) {
  const id = await asUser(u, async (s) => {
    const r = await deps(s).gateway.invoke({
      workspaceId: ws,
      actor: { id: u, kind: "user" },
      toolId: "content.prepare_post",
      input: { channel: "x", format: "text", text },
      sourceContext: { kind: "content_post", brandId: brand },
    });
    if (r.status !== "queued_for_approval") throw new Error(r.status);
    return r.approvalId;
  });
  await asUser(u, async (s) => {
    await deps(s).gateway.decide(ws, id, "approve", owner(u));
    await deps(s).gateway.execute(ws, id, { id: u, kind: "user" });
  });
  return id;
}
/** two X accounts at the provider, the first assigned to `a`, the second to `b` (or left unassigned) */
async function accounts(ws: string, u: string, a: string | null, b: string | null) {
  mock = new MockPublisher(
    [
      {
        providerChannelId: "ch-company",
        network: "twitter",
        accountKey: "twitter:company",
        name: "@company",
        timezone: null,
        disconnected: false,
      },
      {
        providerChannelId: "ch-personal",
        network: "twitter",
        accountKey: "twitter:personal",
        name: "@personal",
        timezone: null,
        disconnected: false,
      },
    ],
    () => NOW,
  );
  return asUser(u, async (s) => {
    const [c1, c2] = await recordChannels(s, ws, "mock", await mock.listChannels(), owner(u));
    if (a) await assignChannelBrand(s, ws, c1!.id, a, owner(u));
    if (b) await assignChannelBrand(s, ws, c2!.id, b, owner(u));
    return { company: c1!.id, personal: c2!.id };
  });
}
const schedule = (ws: string, u: string, sourceApprovalId: string, channelId: string) =>
  asUser(u, (s) =>
    requestScheduling({ ...deps(s), publisher: mock }, ws, owner(u), { sourceApprovalId, channelId, localTime: "2026-11-20T09:30" }, NOW),
  );

beforeEach(async () => {
  ({ UA, UB } = testUsers({ UA, UB }));
  h = await openTestHarness();
  WA = await asUser(UA, (s) => s.provisionWorkspace("A"));
  WB = await asUser(UB, (s) => s.provisionWorkspace("B"));
  await asUser(UA, (s) => s.configureOwnerBrands(WA)); // A is the owner's workspace (AAF_BRANDS_WORKSPACE_ID)
  mock = new MockPublisher(undefined, () => NOW);
});
afterEach(async () => h.close());

describe("brands: one workspace, two publishing identities", () => {
  it("a client workspace gets one neutral brand of its own, never the owner's brands", async () => {
    expect((await brands(WB, UB)).map((b) => [b["slug"], b["name"], b["kind"], b["isPrimary"]])).toEqual([["main", "B", "company", true]]);
  });
  it("only an owner or admin of that workspace can make its brands the owner's; it is idempotent and keeps later edits", async () => {
    await expect(asUser(UA, (s) => s.configureOwnerBrands(WB))).rejects.toThrow(/forbidden/); // another tenant
    expect((await brands(WB, UB)).map((b) => b["slug"])).toEqual(["main"]);
    const company = await brandId(WA, UA, "ampassador");
    await asUser(UA, (s) => s.updateBrand(WA, company, { name: "Ampassador Studio", profile: {} }));
    await asUser(UA, (s) => s.configureOwnerBrands(WA));
    expect((await brands(WA, UA)).map((b) => [b["slug"], b["name"]])).toEqual([
      ["ampassador", "Ampassador Studio"],
      ["theodoros-ampas", "Theodoros Ampas"],
    ]);
  });
  it("a text post must name its brand: there is no default to the primary brand", async () => {
    await expect(
      asUser(UA, (s) =>
        deps(s).gateway.invoke({
          workspaceId: WA,
          actor: { id: UA, kind: "user" },
          toolId: "content.prepare_post",
          input: { channel: "x", format: "text", text: "no brand" },
          sourceContext: { kind: "content_post" },
        }),
      ),
    ).rejects.toThrow(/brand_missing/);
    // nor can it borrow a brand of another workspace
    const other = await brandId(WB, UB, "main");
    await expect(postFor(WA, UA, other, "foreign brand")).rejects.toThrow(/brand_missing/);
  });
  it("the owner's workspace has Ampassador (primary, company) and Theodoros Ampas (personal), and sees only its own", async () => {
    const list = await brands(WA, UA);
    expect(list.map((b) => [b["slug"], b["kind"], b["isPrimary"]])).toEqual([
      ["ampassador", "company", true],
      ["theodoros-ampas", "personal", false],
    ]);
    expect((list[0]!["profile"] as { website?: string }).website).toBe("https://ampassador.com");
    // another tenant cannot read A's brands
    expect((await asUser(UB, (s) => s.listBrands(WA))).length).toBe(0);
  });

  it("content keeps its brand: a new script takes the chosen brand, its versions and video projects inherit it", async () => {
    const personal = await brandId(WA, UA, "theodoros-ampas");
    const brief = {
      idea: "What I learned shipping a research tool",
      evidence: "My research importer dropped 12 of 21 hand-picked lines on its first real run. Every automated test had passed.",
      evidenceSource: "commit a541042",
      audience: "founders",
      objective: "credibility",
      platform: "linkedin",
      language: "en",
      durationSec: 30,
    } as never;
    const ids = await asUser(UA, async (s) => {
      const f = new FactoryStore(s.db);
      const { id: scriptId } = await createScript(f, WA, owner(UA), brief, "assemble", undefined, null, null, personal);
      const first = (await f.getScript(WA, scriptId))!;
      const v2 = await f.newVersion(WA, first, ScriptContent.parse(first["content"]), "user:a");
      const projectId = await f.insertProject(WA, {
        scriptId,
        templateId: "basic_motion",
        params: {} as never,
        voice: "none",
        by: "user:a",
      });
      return { scriptId, v2: typeof v2 === "string" ? v2 : (v2 as { id: string }).id, projectId };
    });
    const got = await asUser(UA, async (s) => {
      const f = new FactoryStore(s.db);
      return [
        (await f.getScript(WA, ids.scriptId))!["brandId"],
        (await f.getScript(WA, ids.v2))!["brandId"],
        (await f.getProject(WA, ids.projectId))!["brandId"],
      ];
    });
    expect(got).toEqual([personal, personal, personal]);
    // the per-brand studio lists show only that brand's work
    const company = await brandId(WA, UA, "ampassador");
    expect((await asUser(UA, (s) => new FactoryStore(s.db).listProjects(WA, company))).length).toBe(0);
    expect((await asUser(UA, (s) => new FactoryStore(s.db).listProjects(WA, personal))).length).toBe(1);
    // research configurations default to the primary brand and filter the same way
    await asUser(UA, (s) =>
      new ResearchStore(s.db).insertConfig(
        WA,
        {
          name: "Personal market",
          market: "founders",
          audience: "founders",
          countries: [],
          languages: ["en"],
          platforms: ["linkedin"],
          competitors: [],
          keywords: [],
          topics: ["AI pilots"],
          periodDays: 30,
          budgetUsd: 0,
          maxItems: 10,
          permittedUseConfirmed: false,
        } as never,
        "user:a",
        personal,
      ),
    );
    expect((await asUser(UA, (s) => new ResearchStore(s.db).listConfigs(WA, personal))).length).toBe(1);
    expect((await asUser(UA, (s) => new ResearchStore(s.db).listConfigs(WA, company))).length).toBe(0);
  });

  it("a personal post is scheduled only through a personal account; the company account is refused, and the reverse", async () => {
    const company = await brandId(WA, UA, "ampassador");
    const personal = await brandId(WA, UA, "theodoros-ampas");
    const ch = await accounts(WA, UA, company, personal);
    const personalPost = await postFor(WA, UA, personal, "I tried shipping on real data first. It broke in a useful way.");
    const companyPost = await postFor(WA, UA, company, "Ampassador: test AI on your real work, not a demo.");
    expect((await asUser(UA, (s) => s.getApproval(WA, personalPost)))!["brandId"]).toBe(personal);

    await expect(schedule(WA, UA, personalPost, ch.company)).rejects.toThrow(/belongs to another brand/);
    await expect(schedule(WA, UA, companyPost, ch.personal)).rejects.toThrow(/belongs to another brand/);
    const ok1 = await schedule(WA, UA, personalPost, ch.personal);
    const ok2 = await schedule(WA, UA, companyPost, ch.company);
    expect((await asUser(UA, (s) => s.getPublication(WA, ok1.publicationId)))!["brandId"]).toBe(personal);
    expect((await asUser(UA, (s) => s.getPublication(WA, ok2.publicationId)))!["brandId"]).toBe(company);
    // the publishing approval carries the brand as its context
    expect((await asUser(UA, (s) => s.getApproval(WA, ok1.approvalId)))!["brandId"]).toBe(personal);
    expect(mock.creates).toBe(0); // nothing was sent: scheduling still needs its own double-confirmed approval
  });

  it("the database itself refuses a cross-brand or unassigned publication, whatever the application does", async () => {
    const company = await brandId(WA, UA, "ampassador");
    const personal = await brandId(WA, UA, "theodoros-ampas");
    const ch = await accounts(WA, UA, company, null);
    const post = await postFor(WA, UA, personal, "A personal note.");
    const insert = (channelId: string, brand: string) =>
      asUser(UA, (s) =>
        s.insertPublication({
          id: crypto.randomUUID(),
          workspaceId: WA,
          sourceApprovalId: post,
          contentHash: "x",
          text: "A personal note.",
          channelId,
          dueAt: "2026-11-20T07:30:00Z",
          timezone: "Europe/Athens",
          createdBy: "user:a",
          brandId: brand,
        }),
      );
    await expect(insert(ch.company, personal)).rejects.toThrow(/cross_brand/);
    await expect(insert(ch.personal, personal)).rejects.toThrow(/brand_unassigned/);
    // and the code path says so in words before the database has to
    await expect(schedule(WA, UA, post, ch.personal)).rejects.toThrow(/Assign this social account to a brand/);
  });

  it("an account with scheduled posts of one brand cannot be moved to the other brand", async () => {
    const company = await brandId(WA, UA, "ampassador");
    const personal = await brandId(WA, UA, "theodoros-ampas");
    const ch = await accounts(WA, UA, company, personal);
    await schedule(WA, UA, await postFor(WA, UA, company, "Company post."), ch.company);
    await expect(asUser(UA, (s) => assignChannelBrand(s, WA, ch.company, personal, owner(UA)))).rejects.toThrow(
      /scheduled posts of another brand/,
    );
    // a member cannot assign accounts at all
    await expect(asUser(UA, (s) => assignChannelBrand(s, WA, ch.personal, company, { id: UA, role: "member" }))).rejects.toThrow(
      /owner or an admin/,
    );
  });

  it("the same approved post cannot go live twice for one brand on one network, even through a second account", async () => {
    const company = await brandId(WA, UA, "ampassador");
    const ch = await accounts(WA, UA, company, company); // two X account records, both the company's
    const post = await postFor(WA, UA, company, "One post, one time.");
    await schedule(WA, UA, post, ch.company);
    await expect(schedule(WA, UA, post, ch.personal)).rejects.toThrow(/already scheduled or published for this brand on X/);
    await expect(schedule(WA, UA, post, ch.company)).rejects.toThrow(); // and never twice on the same account
    expect((await asUser(UA, (s) => s.listPublications(WA))).length).toBe(1);
  });

  it("one idea repurposed for both brands becomes two distinct approved versions, each on its own brand's account", async () => {
    const company = await brandId(WA, UA, "ampassador");
    const personal = await brandId(WA, UA, "theodoros-ampas");
    const ch = await accounts(WA, UA, company, personal);
    const a = await postFor(WA, UA, company, "Ampassador ran its research importer on real data: 12 of 21 lines were dropped.");
    const b = await postFor(WA, UA, personal, "I ran my research importer on real data. It dropped 12 of 21 lines.");
    const pa = await schedule(WA, UA, a, ch.company);
    const pb = await schedule(WA, UA, b, ch.personal);
    expect(a).not.toBe(b);
    const pubs = await asUser(UA, (s) => s.listPublications(WA));
    expect(pubs.map((p) => [p["id"], p["brandSlug"], p["channelName"]]).sort()).toEqual(
      [
        [pa.publicationId, "ampassador", "@company"],
        [pb.publicationId, "theodoros-ampas", "@personal"],
      ].sort(),
    );
  });
});
