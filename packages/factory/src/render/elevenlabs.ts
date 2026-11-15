import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { DomainError } from "@aaf/core";
import { ffmpeg, probeDuration } from "./ffmpeg";
import type { WordMark } from "./voice";

/**
 * ElevenLabs adapter (pattern from SimplyClone's gen-vo.mjs): one take per beat through the with-timestamps endpoint,
 * so every caption word has its measured time. Paid speech is never generated implicitly:
 *  - the caller passes an approved character budget; a take that is not cached and would exceed it is refused with
 *    the exact count (`approval_required`), so a person decides before any charge;
 *  - takes are cached by a hash of (voice, model, settings, spoken text): an unchanged line is never paid for twice;
 *  - every paid request is appended to a usage log (characters, voice, hash, request id, never the text of the key).
 * The API key stays in the server environment and is never written to disk, logs or the page.
 */

export const ElevenVoiceSettings = z.object({
  stability: z.number().min(0).max(1).default(0.5),
  similarity_boost: z.number().min(0).max(1).default(0.8),
  style: z.number().min(0).max(1).default(0.2),
  use_speaker_boost: z.boolean().default(true),
  /** 0.7 slower .. 1.2 faster */
  speed: z.number().min(0.7).max(1.2).default(1),
});
export const ElevenConfig = z.object({
  voiceId: z.string().regex(/^[A-Za-z0-9]{10,40}$/),
  voiceName: z.string().max(80).default(""),
  modelId: z.enum(["eleven_multilingual_v2", "eleven_turbo_v2_5", "eleven_flash_v2_5"]).default("eleven_multilingual_v2"),
  settings: ElevenVoiceSettings.prefault({}),
  /** "premade" stock voice, or "cloned": a custom voice that needs a recorded consent reference */
  kind: z.enum(["premade", "cloned"]).default("premade"),
  consentRef: z.string().max(200).nullable().default(null),
  /** spoken substitutions for pronunciation; the subtitles keep the written word (one word for one word) */
  pronunciations: z.array(z.object({ write: z.string().min(1).max(40), say: z.string().min(1).max(40) })).max(30).default([]),
});
export type ElevenConfig = z.infer<typeof ElevenConfig>;

export interface ElevenContext {
  apiKey: string | undefined;
  /** cache folder (shared across renders) */
  cacheDir: string;
  /** characters a person approved for NEW (uncached) takes in this run; 0 = only cached takes may be used */
  approvedChars: number;
  /** running total of characters spent in this run (mutated) */
  spent: { chars: number };
  /** injectable for tests */
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

/** The text actually sent: pronunciation substitutions applied word by word (so word timings still map 1:1). */
export function spokenText(text: string, cfg: ElevenConfig): string {
  if (!cfg.pronunciations.length) return text;
  return text
    .split(/(\s+)/)
    .map((tok) => {
      const bare = tok.replace(/[.,!?;:]+$/, "");
      const tail = tok.slice(bare.length);
      const p = cfg.pronunciations.find((x) => x.write.toLowerCase() === bare.toLowerCase());
      return p ? p.say.replace(/\s+/g, "-") + tail : tok;
    })
    .join("");
}

export const takeHash = (text: string, cfg: ElevenConfig) =>
  createHash("sha256").update(JSON.stringify({ v: cfg.voiceId, m: cfg.modelId, s: cfg.settings, t: spokenText(text, cfg) })).digest("hex");

/** Characters a set of lines would cost (uncached only), without calling anything. */
export function estimateChars(lines: string[], cfg: ElevenConfig, cacheDir: string): { total: number; uncached: number; cachedLines: number } {
  let total = 0;
  let uncached = 0;
  let cachedLines = 0;
  for (const l of lines) {
    const n = [...spokenText(l, cfg)].length;
    total += n;
    if (fs.existsSync(path.join(cacheDir, takeHash(l, cfg) + ".json"))) cachedLines++;
    else uncached += n;
  }
  return { total, uncached, cachedLines };
}

function assertConsent(cfg: ElevenConfig) {
  if (cfg.kind === "cloned" && !cfg.consentRef)
    throw new DomainError("consent_required", "A cloned voice needs a recorded consent reference (who consented, when, for what) before use");
}

/**
 * Synthesizes one beat to a 48 kHz mono WAV and writes `<wav>.words.json` with measured word times.
 * Returns seconds. Uses the cache when it can; otherwise spends from the approved budget or refuses.
 */
export async function synthesizeEleven(text: string, outWav: string, cfg: ElevenConfig, ctx: ElevenContext): Promise<{ sec: number; cached: boolean; chars: number }> {
  assertConsent(cfg);
  fs.mkdirSync(ctx.cacheDir, { recursive: true });
  const h = takeHash(text, cfg);
  const mp3 = path.join(ctx.cacheDir, h + ".mp3");
  const meta = path.join(ctx.cacheDir, h + ".json");
  const said = spokenText(text, cfg);
  const chars = [...said].length;
  const cached = fs.existsSync(mp3) && fs.existsSync(meta);
  if (!cached) {
    if (!ctx.apiKey) throw new DomainError("voice_unavailable", "ElevenLabs: ELEVENLABS_API_KEY is not configured for this workspace");
    if (ctx.spent.chars + chars > ctx.approvedChars)
      throw new DomainError(
        "approval_required",
        `ElevenLabs: this take needs ${chars} new characters (${ctx.spent.chars} already spent of ${ctx.approvedChars} approved). Approve the characters before generating; nothing was sent.`,
      );
    const f = ctx.fetchImpl ?? fetch;
    const r = await f(`https://api.elevenlabs.io/v1/text-to-speech/${cfg.voiceId}/with-timestamps?output_format=mp3_44100_128`, {
      method: "POST",
      headers: { "xi-api-key": ctx.apiKey, "content-type": "application/json" },
      body: JSON.stringify({ text: said, model_id: cfg.modelId, voice_settings: cfg.settings }),
    });
    if (!r.ok) throw new DomainError("voice_failed", `ElevenLabs ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const j = (await r.json()) as { audio_base64: string; alignment: { characters: string[]; character_start_times_seconds: number[]; character_end_times_seconds: number[] } };
    ctx.spent.chars += chars;
    const A = j.alignment;
    const spans: { t0: number; t1: number }[] = [];
    let cur: { t0: number; t1: number } | null = null;
    A.characters.forEach((c, i) => {
      if (/\s/.test(c)) {
        if (cur) spans.push(cur);
        cur = null;
        return;
      }
      if (!cur) cur = { t0: A.character_start_times_seconds[i]!, t1: A.character_end_times_seconds[i]! };
      else cur.t1 = A.character_end_times_seconds[i]!;
    });
    if (cur) spans.push(cur);
    fs.writeFileSync(mp3, Buffer.from(j.audio_base64, "base64"));
    fs.writeFileSync(meta, JSON.stringify({ hash: h, voiceId: cfg.voiceId, modelId: cfg.modelId, chars, spans }));
    fs.appendFileSync(
      path.join(ctx.cacheDir, "usage.jsonl"),
      JSON.stringify({ at: (ctx.now ?? (() => new Date()))().toISOString(), provider: "elevenlabs", voiceId: cfg.voiceId, modelId: cfg.modelId, chars, hash: h, requestId: r.headers.get("request-id") }) + "\n",
    );
  }
  const m = JSON.parse(fs.readFileSync(meta, "utf8")) as { spans: { t0: number; t1: number }[] };
  // decode to 48 kHz mono WAV; trim nothing (marks are relative to the file start)
  ffmpeg(["-i", mp3, "-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le", outWav]);
  const sec = probeDuration(outWav);
  const written = text.trim().split(/\s+/).filter(Boolean);
  const words: WordMark[] =
    m.spans.length === written.length
      ? written.map((w, i) => ({ word: w, start: +m.spans[i]!.t0.toFixed(3), end: +m.spans[i]!.t1.toFixed(3) }))
      : // alignment and written words differ (e.g. a symbol spoken as a word): spread the written words over the spoken span
        written.map((w, i) => {
          const a = m.spans[0]?.t0 ?? 0;
          const b = m.spans.at(-1)?.t1 ?? sec;
          return { word: w, start: +(a + ((b - a) * i) / written.length).toFixed(3), end: +(a + ((b - a) * (i + 1)) / written.length).toFixed(3) };
        });
  fs.writeFileSync(outWav.replace(/\.wav$/, ".words.json"), JSON.stringify({ timing: m.spans.length === written.length ? "measured" : "estimated", words }));
  return { sec, cached, chars };
}

/** Lists the voices this key can use (free call). Returns id, name and labels only. */
export async function listElevenVoices(apiKey: string | undefined, fetchImpl: typeof fetch = fetch) {
  if (!apiKey) throw new DomainError("voice_unavailable", "ElevenLabs: ELEVENLABS_API_KEY is not configured for this workspace");
  const r = await fetchImpl("https://api.elevenlabs.io/v2/voices?page_size=100", { headers: { "xi-api-key": apiKey } });
  if (!r.ok) throw new DomainError("voice_failed", `ElevenLabs ${r.status}`);
  const j = (await r.json()) as { voices: { voice_id: string; name: string; category: string; labels?: Record<string, string>; preview_url?: string }[] };
  return j.voices.map((v) => ({ id: v.voice_id, name: v.name, category: v.category, labels: v.labels ?? {}, previewUrl: v.preview_url ?? null }));
}
