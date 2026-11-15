import { z } from "zod";
import { DomainError, payloadHash } from "@aaf/core";
import type { ModelRouter } from "@aaf/brain";

/**
 * Script Studio. A script is a sequence of timed beats: hook -> scenes -> CTA. Each beat has the words that are SPOKEN
 * (voice) and the short text SHOWN on screen. Scripts are built from the owner's own evidence (real projects and work),
 * either assembled deterministically from their words or drafted by the Anthropic API through the budgeted router.
 * A template is never presented as AI output, and AI output is discarded if it cites evidence that does not exist.
 */

export const LANGUAGES = ["en", "el", "fr", "de", "es"] as const;
export const PLATFORMS = ["instagram_reels", "tiktok", "youtube_shorts", "linkedin", "x"] as const;
export const OBJECTIVES = ["awareness", "credibility", "conversation", "demand", "conversion"] as const;
export const VISUALS = ["title", "point", "stat", "compare", "screen", "quote", "cta"] as const;

export const Beat = z.object({
  id: z.string().regex(/^[a-z0-9_-]{1,32}$/),
  voice: z.string().trim().min(1).max(420),
  onScreen: z.string().trim().max(90),
  visual: z.enum(VISUALS),
  /** for visual "stat": a number that must come from the evidence */
  stat: z.object({ value: z.string().max(16), label: z.string().max(40) }).optional(),
});
export type Beat = z.infer<typeof Beat>;

export const Evidence = z.object({ id: z.string().max(16), text: z.string().max(600), source: z.string().max(200) });
export const ScriptContent = z.object({
  title: z.string().trim().min(1).max(120),
  language: z.enum(LANGUAGES),
  platform: z.enum(PLATFORMS),
  durationSec: z.number().int().min(10).max(90),
  audience: z.string().trim().min(1).max(160),
  objective: z.enum(OBJECTIVES),
  hook: Beat,
  scenes: z.array(Beat).min(1).max(8),
  cta: Beat,
  evidence: z.array(Evidence).min(1).max(12),
  /** claims a person must check before publishing */
  claimsToVerify: z.array(z.string().max(200)).max(10),
  origin: z.enum(["assembled_from_evidence", "ai_draft", "ai_variation", "edited"]),
  model: z.string().max(120).nullable(),
});
export type ScriptContent = z.infer<typeof ScriptContent>;

export const scriptHash = (s: ScriptContent) => payloadHash(s);
export const beatsOf = (s: ScriptContent): Beat[] => [s.hook, ...s.scenes, s.cta];
export const wordCount = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;
/** Conversational narration is about 2.5 words per second. */
export const WORDS_PER_SECOND = 2.5;
export const spokenSeconds = (s: ScriptContent) => beatsOf(s).reduce((n, b) => n + wordCount(b.voice), 0) / WORDS_PER_SECOND;

/** Reasons a script is not ready to lock (empty means ready). Deterministic. */
export function scriptProblems(s: ScriptContent): string[] {
  const p: string[] = [];
  const secs = spokenSeconds(s);
  if (secs > s.durationSec * 1.15) p.push(`About ${Math.round(secs)}s of narration for a ${s.durationSec}s video: cut words`);
  if (secs < s.durationSec * 0.5) p.push(`Only about ${Math.round(secs)}s of narration for a ${s.durationSec}s video`);
  if (wordCount(s.hook.voice) > 12) p.push("The hook is longer than 12 words: it will not land in the first 3 seconds");
  for (const b of beatsOf(s)) if (b.onScreen.length > 60) p.push(`On-screen text of "${b.id}" is longer than 60 characters`);
  if (
    GENERIC.test(
      beatsOf(s)
        .map((b) => b.voice)
        .join(" "),
    )
  )
    p.push("Reads as generic motivational content; say something specific from the work");
  return p;
}

/** Phrases that mark generic AI motivation rather than evidence. */
export const GENERIC =
  /\b(unlock (your|the) (full )?potential|game[- ]changer|in today's fast-paced|level up|hustle|crush(ing)? it|10x your|secret sauce|revolutioni[sz]e|dive in(to)?|let's dive)\b/i;

export interface ScriptBrief {
  idea: string;
  /** the owner's own words about a real project; required */
  evidence: string;
  evidenceSource: string;
  audience: string;
  objective: (typeof OBJECTIVES)[number];
  platform: (typeof PLATFORMS)[number];
  language: (typeof LANGUAGES)[number];
  durationSec: number;
  cta?: string;
  /** a hook the owner already chose (e.g. edited on a research opportunity): an AI draft keeps it word for word */
  hook?: string;
  /**
   * Research evidence carried into the script (customer questions, observed posts, with their URLs). Ids e2..e12;
   * a scene may cite them and a stat may use their numbers. e1 stays the owner's own words.
   */
  sources?: { id: string; text: string; source: string }[];
}

/** e1 (the owner's evidence) followed by the research sources, as stored in the script. */
const evidenceOf = (b: ScriptBrief) => [
  { id: "e1", text: b.evidence.slice(0, 600), source: b.evidenceSource || "owner note" },
  ...(b.sources ?? []).slice(0, 11).map((x, i) => ({ id: `e${i + 2}`, text: x.text.slice(0, 600), source: x.source.slice(0, 200) })),
];

const sentences = (t: string) =>
  t
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((x) => x.trim())
    .filter((x) => x.length > 3);
/** words a cut line must not end on ("...a record that does") */
const WEAK = new Set(
  "a an the that which who with from of to for in on at by and or but it its is are was were be been does do did any not no than as this these those our my your their very".split(
    " ",
  ),
);
/** Shortens to at most `max` characters, preferring a clause boundary and never ending on a function word. */
export const shortLine = (t: string, max = 48) => {
  const clean = t.trim().replace(/[.!?]+$/, "");
  if (clean.length <= max) return clean;
  const clause = clean.split(/[,;:—–-]\s/)[0]!;
  if (clause.length <= max && clause.split(" ").length >= 3) return clause;
  const words: string[] = [];
  for (const x of clean.split(" ")) {
    if ([...words, x].join(" ").length > max) break;
    words.push(x);
  }
  while (words.length > 2 && WEAK.has(words[words.length - 1]!.toLowerCase().replace(/[^a-z]/g, ""))) words.pop();
  return words.join(" ") || clean.slice(0, max);
};
// a unit counts only as a whole word ("21 hand-picked" is 21, not "21 h"); a trailing comma or full stop is not part of it
const firstNumber = (t: string) =>
  /(\d[\d.,]*(?:\s?(?:%|€|\$)|\s?(?:hours|minutes|days|min|h|x)\b)?)/i
    .exec(t)?.[1]
    ?.trim()
    .replace(/[.,]$/, "");

/**
 * No model involved: the owner's own sentences become the beats, in order. Labelled "assembled_from_evidence" everywhere.
 * This is what runs when no model is configured, and it never invents a fact.
 */
export function scriptFromEvidence(b: ScriptBrief): ScriptContent {
  const ev = sentences(b.evidence);
  if (ev.length < 2)
    throw new DomainError("invalid_input", "Write at least two sentences about the real work so the script has something to say");
  const budget = Math.round(b.durationSec * WORDS_PER_SECOND);
  const hookText = shortLine(b.idea.trim() || ev[0]!, 70);
  const body: Beat[] = [];
  let used = wordCount(hookText);
  for (const [i, s] of ev.entries()) {
    if (body.length >= 6 || used + wordCount(s) > budget - 10) break;
    used += wordCount(s);
    const num = firstNumber(s);
    body.push({
      id: `s${i + 1}`,
      voice: s,
      onScreen: shortLine(s),
      visual: num ? "stat" : i === 0 ? "title" : "point",
      ...(num ? { stat: { value: num.slice(0, 16), label: shortLine(s.replace(num, "").replace(/\s+/g, " ").trim(), 40) } } : {}),
    });
  }
  if (!body.length) body.push({ id: "s1", voice: ev[0]!, onScreen: shortLine(ev[0]!), visual: "title" });
  const cta = b.cta?.trim() || "Ask me in the comments how this would work for you.";
  return ScriptContent.parse({
    title: shortLine(b.idea || ev[0]!, 100),
    language: b.language,
    platform: b.platform,
    durationSec: b.durationSec,
    audience: b.audience,
    objective: b.objective,
    hook: {
      id: "hook",
      voice: hookText.endsWith("?") || /[.!]$/.test(hookText) ? hookText : `${hookText}.`,
      onScreen: shortLine(hookText, 44),
      visual: "title",
    },
    scenes: body,
    cta: { id: "cta", voice: cta, onScreen: shortLine(cta, 44), visual: "cta" },
    evidence: evidenceOf(b),
    claimsToVerify: ev
      .filter((s) => firstNumber(s))
      .map((s) => `Check the number in: "${shortLine(s, 120)}"`)
      .slice(0, 10),
    origin: "assembled_from_evidence",
    model: null,
  });
}

const AiScript = z.object({
  title: z.string().max(120),
  hook: z.object({ voice: z.string().max(200), onScreen: z.string().max(60) }),
  scenes: z
    .array(
      z.object({
        voice: z.string().max(420),
        onScreen: z.string().max(60),
        visual: z.enum(["title", "point", "stat", "compare", "screen", "quote"]),
        stat: z.object({ value: z.string().max(16), label: z.string().max(40) }).nullable(),
        evidenceIds: z.array(z.string()).max(6),
      }),
    )
    .min(2)
    .max(7),
  cta: z.object({ voice: z.string().max(200), onScreen: z.string().max(60) }),
  claimsToVerify: z.array(z.string().max(200)).max(10),
});

const LANG_NAME: Record<string, string> = { en: "English", el: "Greek", fr: "French", de: "German", es: "Spanish" };
const SYSTEM = `You write short-form video scripts (Reels, Shorts, TikTok) for an independent AI implementation partner.
Rules:
- Use ONLY facts in the EVIDENCE. Never invent numbers, clients, results or quotes. Every scene lists the evidence ids it uses.
- Hook: one concrete line, at most 12 words, spoken in the first 3 seconds. It states a specific tension from the work, not a question to the audience like "Did you know".
- One idea per scene. Plain spoken sentences. No hashtags, emojis, links or prices.
- No generic motivation ("unlock potential", "game-changer", "level up", "in today's fast-paced world"). Say what was actually built, measured or learned.
- Write natively in the requested language and adapt examples and the CTA to that market; never translate word for word.
- The CTA asks for one small, specific action (a comment keyword, a question). No sales pressure.
- On-screen text is a short summary of the spoken line (at most 6 words), not a copy of it.
- A "stat" scene states OUR result: its number must appear in e1 (our own evidence), never one from e2 or later. If e1
  contains no number, use no "stat" scene at all.
- Put any claim a person should double-check before publishing in claimsToVerify.`;

export interface ModelInfo {
  model: string;
  tokensIn: number;
  tokensOut: number;
  costEur: number;
  reservedEur?: number;
  latencyMs: number;
  billing: string;
}

function toContent(b: ScriptBrief, v: z.infer<typeof AiScript>, model: string, origin: ScriptContent["origin"]): ScriptContent {
  const evidence = evidenceOf(b);
  // a stat states OUR result, so its numbers must be in the owner's own evidence (e1), never in research about others.
  // Compared as numbers, so "€40", "40 euros" and "40" all match "40 euros a month"; "400" does not match "40".
  const own = new Set((evidence[0]!.text.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => n.replace(",", ".")));
  for (const s of v.scenes) {
    if (s.evidenceIds.some((id) => !evidence.some((e) => e.id === id)))
      throw new DomainError("llm_ungrounded", "The model cited evidence that does not exist, so the script was discarded.");
    const nums = (s.stat?.value.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => n.replace(",", "."));
    if (s.visual === "stat" && (!s.stat || !nums.length || nums.some((n) => !own.has(n))))
      throw new DomainError("llm_ungrounded", "The model used a number that is not in your evidence, so the script was discarded.");
  }
  const all = [v.hook.voice, ...v.scenes.map((s) => s.voice), v.cta.voice].join(" ");
  if (GENERIC.test(all)) throw new DomainError("llm_generic", "The draft read as generic motivational content and was discarded.");
  return ScriptContent.parse({
    title: v.title,
    language: b.language,
    platform: b.platform,
    durationSec: b.durationSec,
    audience: b.audience,
    objective: b.objective,
    hook: b.hook?.trim()
      ? {
          id: "hook",
          voice: /[.!?]$/.test(b.hook.trim()) ? b.hook.trim() : `${b.hook.trim()}.`,
          onScreen: shortLine(b.hook, 44),
          visual: "title",
        }
      : { id: "hook", voice: v.hook.voice, onScreen: v.hook.onScreen, visual: "title" },
    scenes: v.scenes.map((s, i) => ({
      id: `s${i + 1}`,
      voice: s.voice,
      onScreen: s.onScreen,
      visual: s.visual,
      ...(s.stat ? { stat: s.stat } : {}),
    })),
    cta: { id: "cta", voice: v.cta.voice, onScreen: v.cta.onScreen, visual: "cta" },
    evidence,
    claimsToVerify: v.claimsToVerify,
    origin,
    model,
  });
}

/** AI draft through the budgeted Anthropic router. Throws (never falls back to a template) when no model is configured. */
export async function generateScript(
  router: ModelRouter | undefined,
  ws: string,
  b: ScriptBrief,
  opts: { variationOf?: ScriptContent; angle?: string } = {},
): Promise<{ content: ScriptContent; model: ModelInfo }> {
  if (!router?.available()) throw new DomainError("no_provider", "No model is configured. Use “Assemble from my words” instead.");
  if (sentences(b.evidence).length < 2) throw new DomainError("invalid_input", "Write at least two sentences about the real work");
  const user = [
    `LANGUAGE: ${LANG_NAME[b.language]}`,
    `PLATFORM: ${b.platform}; TARGET LENGTH: ${b.durationSec} seconds (about ${Math.round(b.durationSec * WORDS_PER_SECOND)} spoken words in total)`,
    `AUDIENCE: ${b.audience}`,
    `OBJECTIVE: ${b.objective}`,
    `IDEA: ${b.idea}`,
    b.cta ? `PREFERRED CTA: ${b.cta}` : "",
    b.hook ? `HOOK (chosen by the owner; it opens the video word for word, write the scenes to follow it): ${b.hook}` : "",
    opts.variationOf
      ? `WRITE A GENUINELY DIFFERENT VERSION (new hook and structure${opts.angle ? `, angle: ${opts.angle}` : ""}) OF: ${opts.variationOf.hook.voice} / ${opts.variationOf.scenes.map((s) => s.voice).join(" ")}`
      : "",
    `EVIDENCE e1 (${b.evidenceSource || "owner note"}): ${b.evidence}`,
    ...evidenceOf(b)
      .slice(1)
      .map(
        (e) =>
          `EVIDENCE ${e.id} (research about OTHER people: what customers ask or what other creators post; cite it for context, never present its numbers or claims as our results) ${e.source}: ${e.text}`,
      ),
  ]
    .filter(Boolean)
    .join("\n");
  const r = await router.structured(ws, "draft", "hybrid", { system: SYSTEM, user, maxOutputTokens: 4000, timeoutMs: 45_000 }, AiScript);
  const content = toContent(b, r.value, r.modelLabel, opts.variationOf ? "ai_variation" : "ai_draft");
  return {
    content,
    model: {
      model: r.modelLabel,
      tokensIn: r.tokensIn,
      tokensOut: r.tokensOut,
      costEur: r.costEur,
      reservedEur: r.reservedEur,
      latencyMs: r.latencyMs,
      billing: r.billing,
    },
  };
}

/** Applies a person's edit to one beat; the result is a new, unlocked version marked "edited". */
export function editBeat(s: ScriptContent, beatId: string, patch: { voice?: string; onScreen?: string }): ScriptContent {
  const upd = (b: Beat): Beat =>
    b.id === beatId
      ? {
          ...b,
          ...(patch.voice !== undefined ? { voice: patch.voice } : {}),
          ...(patch.onScreen !== undefined ? { onScreen: patch.onScreen } : {}),
        }
      : b;
  if (!beatsOf(s).some((b) => b.id === beatId)) throw new DomainError("not_found", `No beat ${beatId}`);
  return ScriptContent.parse({ ...s, hook: upd(s.hook), scenes: s.scenes.map(upd), cta: upd(s.cta), origin: "edited" });
}
