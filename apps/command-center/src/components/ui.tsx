import type { ReactNode } from "react";

/*
 * Shared UI primitives of the AAF design system (tokens in app/globals.css). Server-safe, no client state.
 * Public names and props are unchanged; pages keep working, they just look better.
 */
type Tone = "neutral" | "good" | "warn" | "bad" | "demo" | "info";
const tones: Record<Tone, string> = {
  neutral: "border-[var(--line)] bg-[var(--panel-2)] text-[var(--muted)]",
  good: "border-transparent bg-[var(--good-soft)] text-[var(--good)]",
  warn: "border-transparent bg-[var(--warn-soft)] text-[var(--warn)]",
  bad: "border-transparent bg-[var(--bad-soft)] text-[var(--bad)]",
  info: "border-transparent bg-[var(--info-soft)] text-[var(--info)]",
  demo: "border-[var(--warn)] bg-[var(--warn-soft)] text-[var(--warn)] border-dashed",
};
export function Badge({ children, tone = "neutral", dot = false }: { children: ReactNode; tone?: Tone; dot?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium leading-4 ${tones[tone]}`}>
      {dot && <span aria-hidden className="inline-block h-1.5 w-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}
export const DemoBadge = () => <Badge tone="demo">DEMO</Badge>;

export function statusTone(s: string): Tone {
  if (["succeeded", "connected", "approved", "done", "actioned", "locked"].includes(s)) return "good";
  if (["failed", "rejected", "expired", "error", "dead", "unknown_outcome"].includes(s)) return "bad";
  if (["awaiting_approval", "executing", "queued", "running", "not_connected", "new", "rendering"].includes(s)) return "warn";
  if (["draft", "ready"].includes(s)) return "info";
  return "neutral";
}
export const StatusBadge = ({ s }: { s: string }) => (
  <Badge tone={statusTone(s)} dot>
    {s === "not_connected" ? "Needs connection" : s.replaceAll("_", " ")}
  </Badge>
);

export function Card({ title, children, right, sub, id }: { title?: string; children: ReactNode; right?: ReactNode; sub?: ReactNode; id?: string }) {
  return (
    <section className="card p-5" id={id}>
      {title && (
        <div className="card-head">
          <div className="min-w-0">
            <h2 className="card-title">{title}</h2>
            {sub && <p className="card-sub">{sub}</p>}
          </div>
          {right && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{right}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
export const PageTitle = ({ title, sub, right }: { title: string; sub?: string; right?: ReactNode }) => (
  <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
    <div className="min-w-0">
      <h1 className="text-[1.65rem] font-semibold leading-tight tracking-tight">{title}</h1>
      {sub && <p className="muted mt-1.5 max-w-3xl text-sm">{sub}</p>}
    </div>
    {right}
  </header>
);
export const Empty = ({ children }: { children: ReactNode }) => (
  <div className="flex items-start gap-3 rounded-xl border border-dashed border-[var(--line-strong)] bg-[var(--panel-2)] p-4 text-sm">
    <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="mt-0.5 shrink-0 text-[var(--faint)]">
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M3 9h18M8 14h8" strokeLinecap="round" />
    </svg>
    <p className="muted">{children}</p>
  </div>
);
/** A labelled number from real data (never a placeholder). */
export const Stat = ({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "good" | "warn" | "bad" }) => (
  <div className="tile px-4 py-3">
    <div className="eyebrow">{label}</div>
    <div className={`num mt-1 text-2xl font-semibold tracking-tight ${tone ? `c-${tone}` : ""}`}>{value}</div>
    {hint && <div className="muted mt-0.5 text-xs">{hint}</div>}
  </div>
);

export function Provenance({
  items,
}: {
  items: { source: string; recordId?: string; retrievedAt: string; kind?: string; note?: string }[];
}) {
  return (
    <ul className="space-y-1 text-xs">
      {items.map((p, i) => (
        <li key={i} className="muted">
          <span className="font-mono">{p.source}</span>
          {p.recordId ? <span className="font-mono"> #{p.recordId.slice(0, 8)}</span> : null}
          {" · "}
          {p.kind ?? "record"}
          {" · "}
          {new Date(p.retrievedAt).toISOString().slice(0, 16).replace("T", " ")}
          {p.note ? ` · ${p.note}` : ""}
        </li>
      ))}
    </ul>
  );
}
export const fmt = (iso: unknown) => (iso ? new Date(String(iso)).toISOString().slice(0, 16).replace("T", " ") + "Z" : "-");

export type Origin = "ai" | "rules" | "ai+rules" | "template" | "unverified" | "verified" | "demo";
const ORIGIN: Record<Origin, { label: string; tone: Tone; title: string }> = {
  ai: { label: "AI-generated", tone: "warn", title: "Produced by a language model. Treat as a suggestion." },
  "ai+rules": { label: "AI + rules agree", tone: "good", title: "A language model and the deterministic rules reached the same result." },
  rules: { label: "Rule-based", tone: "neutral", title: "Deterministic keyword rules. No model involved." },
  template: { label: "Template-generated", tone: "neutral", title: "Filled from a fixed template. No model involved." },
  unverified: { label: "Unverified", tone: "warn", title: "Not confirmed against a system of record." },
  verified: { label: "Verified record", tone: "good", title: "Matched an exact record in the system of record." },
  demo: { label: "DEMO", tone: "demo", title: "Synthetic example data." },
};
export function OriginBadge({ kind, detail }: { kind: Origin; detail?: string }) {
  const o = ORIGIN[kind];
  return (
    <span title={o.title}>
      <Badge tone={o.tone}>
        {o.label}
        {detail ? ` · ${detail}` : ""}
      </Badge>
    </span>
  );
}

/*
 * The Content-Security-Policy (src/proxy.ts) allows styles only from our stylesheets: inline style="" attributes are
 * ignored in production. Values computed from data therefore go through SVG presentation attributes (allowed), and
 * layout through classes.
 */
/** A 0..1 bar drawn with SVG attributes (CSP-safe), e.g. a score or a share of a sample. */
export function Meter({ value, label, tone = "accent" }: { value: number; label?: string; tone?: "accent" | "warn" | "bad" }) {
  const pct = Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <svg className={`meter-svg tone-${tone}`} viewBox="0 0 100 6" preserveAspectRatio="none" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <rect className="track" x="0" y="0" width="100" height="6" rx="3" />
      <rect className="fill" x="0" y="0" width={pct} height="6" rx="3" />
    </svg>
  );
}
/** Tailwind classes for a media element's aspect ratio (no inline style). */
export function aspectClass(w: unknown, h: unknown): string {
  const r = Number(w) / Number(h);
  if (!isFinite(r) || r <= 0) return "aspect-[9/16]";
  if (Math.abs(r - 9 / 16) < 0.02) return "aspect-[9/16]";
  if (Math.abs(r - 4 / 5) < 0.02) return "aspect-[4/5]";
  if (Math.abs(r - 1) < 0.02) return "aspect-square";
  if (Math.abs(r - 16 / 9) < 0.02) return "aspect-video";
  return r < 1 ? "aspect-[9/16]" : "aspect-video";
}
