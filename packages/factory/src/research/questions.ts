import { sha, type RawQuestion } from "./types";

/**
 * Module B, step 1: from raw text (public comments, our own inbox, a person's notes) keep only what reads as a customer
 * QUESTION, OBJECTION, FRUSTRATION or NEED, with personal identifiers removed BEFORE anything is stored.
 * Commenter names are never collected (the normalisers drop them); here mentions, emails, phones and links go too.
 */

export type QuestionKind = "question" | "objection" | "frustration" | "need";
export interface ExtractedQuestion extends RawQuestion {
  kind: QuestionKind;
  text: string;
  textHash: string;
}

/** Removes personal identifiers: @mentions, emails, phone numbers, URLs. */
export function minimize(t: string): string {
  return t
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]")
    .replace(/https?:\/\/\S+/gi, "[link]")
    .replace(/(^|\s)@[\p{L}\p{N}_.]+/gu, "$1[someone]")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, "[phone]")
    .replace(/\s+/g, " ")
    .trim();
}

const Q_START =
  /^(how|what|why|which|who|when|where|can|could|does|do|did|is|are|should|would|will|any|anyone|πώς|τι|γιατί|ποιο|μπορ|comment|pourquoi|quel|quelle|est-ce|wie|was|warum|welche|kann|cómo|qué|por qué|cuál|puedo|se puede)\b/i;
const OBJECTION =
  /\b(too expensive|too much|not worth|doesn'?t work|won'?t work|overpriced|scam|i don'?t trust|not for (me|us)|why would i|πολύ ακριβ|trop cher|zu teuer|muy caro)\b/i;
const FRUSTRATION =
  /\b(i hate|so hard|struggl\w*|frustrat\w*|annoying|waste of time|can'?t (figure|get|find|seem)|nothing works|stuck|confus\w*|δεν μπορώ)\b/i;
const NEED = /\b(i need|we need|looking for|is there (a|any)|i wish|does anyone know|recommend\w*|ψάχνω|je cherche|ich suche|busco)\b/i;

export function classify(t: string): QuestionKind | null {
  const s = t.trim();
  if (s.length < 12 || s.split(/\s+/).length < 3) return null; // "how?" / "price?" alone says nothing
  if (OBJECTION.test(s)) return "objection";
  if (/\?/.test(s) || Q_START.test(s)) return NEED.test(s) ? "need" : "question";
  if (FRUSTRATION.test(s)) return "frustration";
  if (NEED.test(s)) return "need";
  return null;
}

/** Normalised text used for de-duplication (case, punctuation, whitespace and identifiers ignored). */
export const questionHash = (t: string) =>
  sha(
    t
      .toLowerCase()
      .replace(/\[(email|link|someone|phone)\]/g, "")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim(),
  );

/**
 * Splits long texts (an email body, a paragraph comment) into sentences and keeps the ones that qualify.
 * A MANUAL line was chosen by a person: it is kept whole (not split), and an explicit kind (`| objection`) keeps it even
 * when the keyword classifier would miss it (it misses objections such as "I would blacklist any company that does
 * this"). Without a kind, the classifier decides, so pasted noise ("Thanks, great video!") is still skipped and counted.
 */
export function extractQuestions(raw: RawQuestion[]): ExtractedQuestion[] {
  const out: ExtractedQuestion[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const clean = minimize(r.text);
    const curated = r.origin === "manual";
    const parts = curated ? [clean] : clean.split(/(?<=[.!?])\s+/);
    for (const p of parts) {
      const text = p.trim().slice(0, 400);
      const kind = curated && r.kind && text.length >= 12 ? r.kind : classify(text);
      if (!kind) continue;
      const textHash = questionHash(text);
      if (seen.has(textHash)) continue;
      seen.add(textHash);
      out.push({ ...r, text, kind, textHash });
    }
  }
  return out;
}
