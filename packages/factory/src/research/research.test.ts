import { describe, it, expect } from "vitest";
import type { ModelRouter } from "@aaf/brain";
import {
  ACTORS,
  ApifyClient,
  actorInput,
  estimateUsd,
  normalizeInstagram,
  normalizeTikTok,
  parseCsv,
  parseItemsImport,
  parseQuestionsImport,
  extractQuestions,
  minimize,
  classify,
  clusterQuestions,
  semanticGroups,
  summarizeClusters,
  analyzeSample,
  performanceLabel,
  hookType,
  scoreOpportunity,
  strategistOpportunities,
  assembleOpportunities,
  evidenceBlock,
  nextWeekOf,
  type OppContext,
  type EvidenceRef,
  type ObservedItem,
} from "../index";

// Shapes below follow the verbatim sample outputs on the actor pages (read 2026-11-14). Test fixtures, not market data.
const IG_REEL = {
  inputUrl: "https://www.instagram.com/explore/tags/aiautomation/",
  id: "3101",
  type: "Video",
  shortCode: "Cabc",
  caption: "How we cut invoice chasing from 3 hours to 20 minutes\nComment AUTO for the checklist #ai",
  hashtags: ["ai"],
  url: "https://www.instagram.com/p/Cabc/",
  commentsCount: 41,
  likesCount: -1, // hidden by the owner
  timestamp: "2026-11-01T10:00:00.000Z",
  ownerUsername: "studio.example",
  ownerFullName: "Studio Example",
  videoPlayCount: 12000,
  videoDuration: 24.5,
  productType: "clips",
  latestComments: [
    {
      id: "1",
      text: "@anna.k how much does this cost per month? email me at anna@example.test",
      ownerUsername: "anna.k",
      timestamp: "2026-11-02T08:00:00.000Z",
    },
    { id: "2", text: "🔥🔥", ownerUsername: "bob", timestamp: "2026-11-02T09:00:00.000Z" },
  ],
};
const TT = {
  id: "7001",
  text: "3 mistakes small firms make with AI agents",
  textLanguage: "en",
  createTimeISO: "2026-11-05T12:00:00.000Z",
  webVideoUrl: "https://www.tiktok.com/@ops.example/video/7001",
  playCount: 50000,
  diggCount: 2100,
  commentCount: 80,
  shareCount: 40,
  collectCount: 300,
  authorMeta: { name: "ops.example", fans: 12000 },
  videoMeta: { duration: 31 },
  hashtags: [{ name: "aiagents" }],
};

describe("Apify adapter", () => {
  it("normalises Instagram: hidden likes are unknown (not 0), commenter identities are dropped", () => {
    const it = normalizeInstagram(IG_REEL)!;
    expect(it.metrics).toEqual({ views: 12000, comments: 41 });
    expect("likes" in it.metrics).toBe(false);
    expect(it.format).toBe("video");
    expect(it.authorFollowers).toBeNull();
    expect(JSON.stringify(it.comments)).not.toMatch(/anna\.k|bob/);
    expect(normalizeInstagram({ error: "not_found", url: "x" })).toBeNull();
  });
  it("normalises TikTok, including followers; error items are skipped", () => {
    const it = normalizeTikTok(TT)!;
    expect(it.metrics).toEqual({ views: 50000, likes: 2100, comments: 80, shares: 40, saves: 300 });
    expect(it.authorFollowers).toBe(12000);
    expect(it.hashtags).toEqual(["aiagents"]);
    expect(normalizeTikTok({ errorCode: "PROFILE_PRIVATE", url: "x" })).toBeNull();
  });
  it("bounds every run: total results never exceed maxItems, no downloads or comments are bought on TikTok", () => {
    const req = {
      topics: ["AI automation", "Invoicing"],
      keywords: ["#agents"],
      competitors: ["@rival", "https://www.instagram.com/other/"],
      periodDays: 30,
      maxItems: 30,
    };
    const ig = actorInput("apify_instagram", req);
    expect(ig.maxResults).toBeLessThanOrEqual(30);
    expect((ig.input["directUrls"] as string[]).length).toBe(5);
    expect(ig.input["onlyPostsNewerThan"]).toBe("30 days");
    const tt = actorInput("apify_tiktok", req);
    expect(tt.maxResults).toBeLessThanOrEqual(30);
    expect(tt.input).toMatchObject({ shouldDownloadVideos: false, commentsPerPost: 0, profiles: ["rival", "other"] });
    expect(() => actorInput("apify_tiktok", { ...req, topics: [], keywords: [], competitors: [] })).toThrow(/at least one/);
  });
  it("estimates from the price table", () => {
    expect(estimateUsd("apify_instagram", 1000)).toBe(ACTORS.apify_instagram.usdPer1000);
    expect(estimateUsd("apify_tiktok", 30)).toBeCloseTo((30 / 1000) * ACTORS.apify_tiktok.usdPer1000, 6);
  });
  it("calls the documented endpoints with a bearer token and the provider-side charge ceiling", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.includes("/runs?"))
        return new Response(JSON.stringify({ data: { id: "run1", status: "READY", defaultDatasetId: "ds1" } }), { status: 201 });
      if (url.includes("/actor-runs/run1"))
        return new Response(JSON.stringify({ data: { id: "run1", status: "SUCCEEDED", defaultDatasetId: "ds1", usageTotalUsd: 0.081 } }));
      if (url.includes("/datasets/ds1/items")) return new Response(JSON.stringify([TT]));
      return new Response("nope", { status: 404 });
    }) as unknown as typeof fetch;
    const c = new ApifyClient("tok_test", fake);
    const r = await c.start("clockworks~tiktok-scraper", { hashtags: ["x"] }, { maxTotalChargeUsd: 1.5, timeoutSecs: 600 });
    expect(r.id).toBe("run1");
    expect(calls[0]!.url).toMatch(/\/v2\/actors\/clockworks~tiktok-scraper\/runs\?maxTotalChargeUsd=1\.5&timeout=600&waitForFinish=0$/);
    expect((calls[0]!.init.headers as Record<string, string>)["authorization"]).toBe("Bearer tok_test");
    expect((await c.get("run1")).usageTotalUsd).toBe(0.081);
    expect(calls[2] ? 0 : 1).toBe(1);
    expect(await c.items("ds1", 30)).toHaveLength(1);
    expect(calls.at(-1)!.url).toMatch(/clean=1&format=json&limit=30$/);
    await expect(c.start("bad actor", {}, { maxTotalChargeUsd: 1, timeoutSecs: 1 })).rejects.toThrow(/Unknown actor/);
  });
  it("maps provider failures to explicit errors", async () => {
    const mk = (status: number, body: string) =>
      new ApifyClient("t", (async () => new Response(body, { status })) as unknown as typeof fetch);
    await expect(mk(401, JSON.stringify({ error: { message: "Authentication token is not valid." } })).get("r")).rejects.toMatchObject({
      code: "provider_auth",
    });
    await expect(mk(402, "{}").get("r")).rejects.toMatchObject({ code: "provider_budget" });
    await expect(mk(200, "<html>").get("r")).rejects.toMatchObject({ code: "provider_error" });
    const down = new ApifyClient("t", (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch);
    await expect(down.get("r")).rejects.toMatchObject({ code: "provider_unreachable" });
    expect(() => new ApifyClient("")).toThrow(/not configured/);
  });
});

describe("manual import", () => {
  it("parses quoted CSV and keeps unknown metrics unknown", () => {
    expect(parseCsv('a,b\n"x, y","say ""hi"""\n')).toEqual([
      ["a", "b"],
      ["x, y", 'say "hi"'],
    ]);
    const p = parseItemsImport(
      "platform,url,author,caption,published_at,views,likes\n" +
        'instagram,https://www.instagram.com/p/A1/,@a,"How do you price AI work?",2026-11-01,,12\n' +
        "tiktok,https://www.tiktok.com/@b/video/2,b,Three tools we dropped,2026-11-02,900,\n" +
        ",,,,,,\n",
    );
    expect(p.format).toBe("csv");
    expect(p.items).toHaveLength(2);
    expect(p.items[0]!.metrics).toEqual({ likes: 12 });
    expect(p.items[1]!.metrics).toEqual({ views: 900 });
    expect(p.items[0]!.authorHandle).toBe("a");
  });
  it("recognises Apify exports by their fields", () => {
    expect(parseItemsImport(JSON.stringify([TT, { errorCode: "NOT_FOUND" }])).format).toBe("apify_tiktok_json");
    expect(parseItemsImport(JSON.stringify([IG_REEL])).items[0]!.platform).toBe("instagram");
    expect(() => parseItemsImport("url\n")).toThrow(/header row and at least one/);
    expect(() => parseItemsImport("{nope")).toThrow();
  });
  it("questions: one per line with optional url, date and label", () => {
    const q = parseQuestionsImport(
      "How long does setup take? | https://forum.example.test/t/1 | 2026-10-02\n\nIs my data used for training? ||| sales call",
      "notes",
    );
    expect(q).toMatchObject([
      { sourceUrl: "https://forum.example.test/t/1", sourceLabel: "notes", askedAt: "2026-10-02T00:00:00.000Z" },
      { sourceUrl: null, sourceLabel: "sales call" },
    ]);
  });
});

describe("customer questions: extraction and privacy", () => {
  it("removes identifiers before storage", () => {
    expect(minimize("@anna.k mail anna@example.test or call +30 210 123 4567, see https://x.test/a")).toBe(
      "[someone] mail [email] or call [phone], see [link]",
    );
  });
  it("keeps questions, objections, frustrations and needs; drops noise", () => {
    expect(classify("how much does this cost per month?")).toBe("question");
    expect(classify("way too expensive for a small shop")).toBe("objection");
    expect(classify("I struggle to keep the CRM updated every week")).toBe("frustration");
    expect(classify("looking for a tool that drafts follow ups")).toBe("need");
    expect(classify("🔥🔥")).toBeNull();
    expect(classify("price?")).toBeNull();
    const out = extractQuestions([
      { text: IG_REEL.latestComments[0]!.text, origin: "comment", sourceUrl: IG_REEL.url, sourceLabel: "instagram comment", askedAt: null },
      {
        text: "How much does this cost per month?",
        origin: "comment",
        sourceUrl: IG_REEL.url,
        sourceLabel: "instagram comment",
        askedAt: null,
      },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.text).not.toMatch(/anna/);
  });

  it("keeps a curated manual line whole when the person gives its kind; without one, the classifier still decides", () => {
    // found in the first real import: 12 of 21 hand-picked objections were dropped by the keyword classifier
    const raw = parseQuestionsImport(
      [
        "I would blacklist any company that subjected me to this slop. | https://news.example.test/1 | 2026-06-05 | forum | objection",
        "The AI agent did not identify itself until I asked. It refused a supervisor. | https://news.example.test/2 | 2026-05-28 | forum | frustration",
        "Thanks, great video!",
        "I would blacklist any company that does this to me. | https://news.example.test/3 | 2026-06-05 | forum",
      ].join("\n"),
      "manual",
    );
    expect(raw.map((r) => r.kind)).toEqual(["objection", "frustration", null, null]);
    const out = extractQuestions(raw);
    expect(out.map((q) => q.kind)).toEqual(["objection", "frustration"]);
    expect(out[1]!.text).toBe("The AI agent did not identify itself until I asked. It refused a supervisor.");
    // a scraped comment never carries a person's kind: the classifier filters it as before
    expect(extractQuestions([{ ...raw[0]!, origin: "comment", kind: "objection" }])).toHaveLength(0);
  });
});

describe("clustering", () => {
  const q = (id: string, text: string, src: string) => ({
    id,
    text,
    kind: "question",
    sourceKey: src,
    at: "2026-11-0" + (Number(id.slice(1)) % 9 || 1) + "T00:00:00.000Z",
    language: "en",
  });
  const qs = [
    q("q1", "How much does an AI assistant cost per month?", "s1"),
    q("q2", "What is the monthly price for this kind of automation?", "s2"),
    q("q3", "What would it cost per month for a small team?", "s3"),
    q("q4", "Is my client data safe with these tools?", "s1"),
    q("q5", "What about GDPR and privacy of customer data?", "s2"),
    q("q6", "Which camera do you film with?", "s1"),
  ];
  it("groups paraphrases, separates unrelated questions, and is deterministic", () => {
    const a = clusterQuestions(qs);
    const b = clusterQuestions([...qs].reverse());
    expect(a).toEqual(b);
    const cost = a.find((c) => c.questionIds.includes("q1"))!;
    expect(cost.questionIds.sort()).toEqual(["q1", "q2", "q3"]);
    const priv = a.find((c) => c.questionIds.includes("q4"))!;
    expect(priv.questionIds.sort()).toEqual(["q4", "q5"]);
    expect(a.find((c) => c.questionIds.includes("q6"))!.size).toBe(1);
  });
  it("semantic grouping: the model only partitions ids; unknown and repeated ids are dropped, counts stay in code", async () => {
    const router = fakeRouter({ groups: [{ ids: ["Q1", "Q2", "Q99"] }, { ids: ["Q2", "Q3"] }, { ids: ["Q4", "Q5"] }] });
    const sem = (await semanticGroups(router, "ws", qs))!;
    expect(sem.groups).toEqual([["q1", "q2"], ["q3"], ["q4", "q5"], ["q6"]]);
    const cs = summarizeClusters(qs, sem.groups, "claude-partition:fake");
    expect(cs[0]).toMatchObject({ size: 2, sampleSize: 6, method: "claude-partition:fake" });
    expect(await semanticGroups(router, "ws", qs, 10)).toBeNull(); // does not fit one prompt
  });
  it("never calls a small cluster popular: frequency is within the sample, with its limits", () => {
    const cost = clusterQuestions(qs).find((c) => c.questionIds.includes("q1"))!;
    expect(cost).toMatchObject({ size: 3, sampleSize: 6, sourceCount: 3, confidence: "low" });
    expect(cost.limitations).toMatch(/3 of 6 questions collected/);
    expect(cost.limitations).toMatch(/not a measure of the whole market/);
    expect(cost.limitations).toMatch(/Too few examples/);
  });
});

describe("content signals", () => {
  const base: ObservedItem = {
    platform: "tiktok",
    externalId: "",
    sourceUrl: null,
    authorHandle: "a",
    authorFollowers: null,
    caption: "",
    hashtags: [],
    format: "video",
    durationSec: 20,
    publishedAt: null,
    language: null,
    metrics: {},
    comments: [],
  };
  it("reads hooks from the caption and never labels virality", () => {
    expect(hookType("How we cut invoice chasing in half")).toBe("how_to");
    expect(hookType("Why does nobody automate this?")).toBe("question");
    expect(hookType("5 tools we dropped this year")).toBe("list");
    const items: ObservedItem[] = [1000, 1200, 900, 9000].map((v, i) => ({
      ...base,
      externalId: String(i),
      caption: "Comment GUIDE for the template",
      metrics: { views: v, likes: 10 },
    }));
    items.push({ ...base, externalId: "x", authorHandle: "solo", caption: "No metrics here" });
    const s = analyzeSample(items, ["guide"]);
    expect(s[3]!.relativeToCreator).toEqual({ ratio: 8.18, n: 4 });
    expect(s[3]!.cta).toBe("comment");
    expect(s[4]!.relativeToCreator).toBeNull();
    expect(s[4]!.engagementPerView).toBeNull();
    expect(performanceLabel(s[4]!)).toBe("performance unknown (metrics missing)");
    for (const x of s) expect(performanceLabel(x)).not.toMatch(/viral/i);
  });
  it("needs at least 3 items of a creator for a relative statement", () => {
    const s = analyzeSample(
      [
        { ...base, metrics: { views: 10 } },
        { ...base, externalId: "2", metrics: { views: 1000 } },
      ],
      [],
    );
    expect(s.every((x) => x.relativeToCreator === null)).toBe(true);
  });
});

// ---------------------------------------------------------------- opportunity engine

const NOW = new Date("2026-11-14T12:00:00Z");
const ctx = (): OppContext => ({
  market: "AI implementation for small professional firms",
  audience: "owners of 5-20 person firms",
  topics: ["AI automation"],
  language: "en",
  periodDays: 30,
  now: NOW,
  clusters: [
    {
      id: "c-cost",
      label: "How much does an AI assistant cost per month?",
      kind: "question",
      size: 6,
      sampleSize: 20,
      sourceCount: 3,
      confidence: "medium",
      lastAt: null,
      quotes: [{ text: "How much does an AI assistant cost per month?", url: "https://forum.example.test/1", label: "forum" }],
    },
    {
      id: "c-safe",
      label: "Is my client data safe with these tools?",
      kind: "question",
      size: 2,
      sampleSize: 20,
      sourceCount: 1,
      confidence: "low",
      lastAt: null,
      quotes: [{ text: "Is my client data safe with these tools?", url: null, label: "our inbox" }],
    },
  ],
  items: [
    {
      id: "i1",
      platform: "tiktok",
      url: "https://www.tiktok.com/@x/video/1",
      hook: "3 costs nobody tells you about AI",
      hookType: "list",
      structure: "list",
      format: "video",
      lengthBucket: "15_30s",
      cta: "comment",
      topics: ["AI automation"],
      performance: "2.1x this creator's median views in the sample (n=4)",
      hasMetrics: true,
      publishedAt: "2026-11-10T00:00:00Z",
      observedAt: "2026-11-14T00:00:00Z",
    },
  ],
  internal: [
    {
      id: "ev1",
      title: "Invoice follow-up assistant",
      text: "We built an assistant that drafts invoice follow-ups. It costs the client 40 euros a month in model usage.",
      source: "Client project notes",
    },
  ],
});

function fakeRouter(value: unknown): ModelRouter {
  return {
    available: () => true,
    structured: async () => ({
      value,
      tokensIn: 900,
      tokensOut: 700,
      costEur: 0.02,
      providerId: "fake",
      modelLabel: "fake-model",
      location: "cloud",
      redacted: false,
      priceEstimated: false,
      runtime: "api",
      billing: "api_metered",
      latencyMs: 5,
    }),
  } as unknown as ModelRouter;
}
const ai = (o: Record<string, unknown>) => ({
  topic: "What AI really costs a small firm",
  audience: "owners",
  problem: "They cannot budget for AI",
  clusterIds: ["C1"],
  itemIds: ["M1"],
  internalIds: ["E1"],
  pattern: "list hooks, 15-30s",
  angle: "Our invoice assistant's real monthly cost",
  hook: "Our AI assistant costs 40 euros a month",
  format: "short video",
  style: "basic_motion",
  commercialReason: "Removes the first objection",
  uncertainty: "One project",
  relevance: 5,
  importance: 5,
  originality: 5,
  ...o,
});

describe("opportunity engine", () => {
  it("rejects invented evidence, missing own evidence and long hooks; recomputes confidence from data", async () => {
    const r = await strategistOpportunities(
      fakeRouter({
        opportunities: [
          ai({}),
          ai({ topic: "invented", clusterIds: ["C9"] }),
          ai({ topic: "no own work", internalIds: [] }),
          ai({ topic: "long", hook: "this hook is far too long to be spoken in the first three seconds of a video" }),
          ai({ topic: "trend only", clusterIds: [], itemIds: [] }),
        ],
      }),
      "ws",
      ctx(),
    );
    expect(r.opportunities.map((o) => o.topic)).toEqual(["What AI really costs a small firm"]);
    expect(r.rejected.map((x) => x.reason)).toEqual([
      "cited evidence that does not exist (C9)",
      "no own-work evidence cited",
      "hook longer than 12 words",
      "no market or customer evidence cited",
    ]);
    const o = r.opportunities[0]!;
    expect(o.confidence).toBe("medium"); // from the cluster (medium), not from the model's 5/5
    expect(o.evidence.map((e) => `${e.kind}:${e.id}`)).toEqual(["cluster:c-cost", "item:i1", "internal:ev1"]);
    expect(o.scoreParts["virality"]).toBe("not used");
    expect(r.model?.model).toBe("fake-model");
  });
  it("absolute views never change the rank", () => {
    const refs = (perf: string): EvidenceRef[] => [
      {
        kind: "item",
        id: "i",
        platform: "tiktok",
        url: "https://t.example/1",
        hook: "h",
        performance: perf,
        observedAt: "2026-11-10T00:00:00Z",
        publishedAt: "2026-11-10T00:00:00Z",
      },
      { kind: "internal", id: "e", title: "t", text: "x", source: "s" },
    ];
    expect(scoreOpportunity(refs("50000000 views"), null, NOW).score).toBe(
      scoreOpportunity(refs("performance unknown (metrics missing)"), null, NOW).score,
    );
  });
  it("without own evidence an opportunity is low confidence and scores no originality", () => {
    const s = scoreOpportunity(
      [{ kind: "cluster", id: "c", label: "l", size: 10, sampleSize: 12, sourceCount: 4, confidence: "high", quotes: [] }],
      { relevance: 5, importance: 5, originality: 5 },
      NOW,
    );
    expect(s.confidence).toBe("low");
    expect(s.parts["originality"]).toBe(1);
  });
  it("assembles without a model, deterministically, and says so", () => {
    const a = assembleOpportunities(ctx());
    expect(a).toEqual(assembleOpportunities(ctx()));
    expect(a.origin).toBe("assembled");
    expect(a.opportunities).toHaveLength(2);
    expect(a.opportunities[0]!.uncertainty).toMatch(/Assembled without AI/);
    expect(a.opportunities.every((o) => o.evidence.some((e) => e.kind === "internal"))).toBe(true);
  });
  it("keeps the prompt under the router's input ceiling", () => {
    const c = ctx();
    c.items = Array.from({ length: 200 }, (_, i) => ({ ...c.items[0]!, id: `i${i}`, hook: "x".repeat(300) }));
    expect(evidenceBlock(c).text.length).toBeLessThanOrEqual(7200);
  });
  it("plans for next Monday", () => {
    expect(nextWeekOf(new Date("2026-11-14T12:00:00Z"))).toBe("2026-11-16");
    expect(nextWeekOf(new Date("2026-11-16T12:00:00Z"))).toBe("2026-11-23");
  });
});
