import type { ReactNode } from "react";
import { IconTile } from "./icons";

/*
 * Shared UI primitives of the AAF design system (tokens in app/globals.css). Server-safe, no client state.
 * Public names and props are unchanged; pages keep working, they just look better.
 */
type Tone = "neutral" | "good" | "warn" | "bad" | "demo" | "info" | "accent";
const tones: Record<Tone, string> = {
  neutral: "border-[var(--line)] bg-[var(--panel-2)] text-[var(--muted)]",
  accent: "border-[var(--accent-line)] bg-[var(--accent-soft)] text-[var(--accent-text)]",
  good: "border-transparent bg-[var(--good-soft)] text-[var(--good)]",
  warn: "border-transparent bg-[var(--warn-soft)] text-[var(--warn)]",
  bad: "border-transparent bg-[var(--bad-soft)] text-[var(--bad)]",
  info: "border-transparent bg-[var(--info-soft)] text-[var(--info)]",
  demo: "border-[var(--warn)] bg-[var(--warn-soft)] text-[var(--warn)] border-dashed",
};
export function Badge({ children, tone = "neutral", dot = false }: { children: ReactNode; tone?: Tone; dot?: boolean }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[0.72rem] font-medium leading-4 ${tones[tone]}`}
    >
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

export function Card({
  title,
  children,
  right,
  sub,
  id,
  icon,
}: {
  title?: string;
  children: ReactNode;
  right?: ReactNode;
  sub?: ReactNode;
  id?: string;
  icon?: string;
}) {
  return (
    <section className="card p-5" id={id}>
      {title && (
        <div className="card-head">
          <div className="flex min-w-0 items-center gap-3">
            {icon && <IconTile name={icon} />}
            <div className="min-w-0">
              <h2 className="card-title">{title}</h2>
              {sub && <p className="card-sub">{sub}</p>}
            </div>
          </div>
          {right && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{right}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
export const PageTitle = ({ title, sub, right, eyebrow }: { title: string; sub?: string; right?: ReactNode; eyebrow?: ReactNode }) => (
  <header className="mb-7 flex flex-wrap items-end justify-between gap-4">
    <div className="min-w-0">
      {eyebrow && <div className="eyebrow mb-2">{eyebrow}</div>}
      <h1 className="display">{title}</h1>
      {sub && <p className="muted mt-2 max-w-2xl text-[0.93rem] leading-relaxed">{sub}</p>}
    </div>
    {right}
  </header>
);
export const Empty = ({ children, action }: { children: ReactNode; action?: ReactNode }) => (
  <div className="flex items-start gap-3 rounded-xl border border-dashed border-[var(--line-strong)] p-4 text-sm">
    <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[var(--panel-2)] text-[var(--faint)]">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        <path d="M4 7h16M4 12h10M4 17h6" />
      </svg>
    </span>
    <div className="min-w-0 pt-1.5">
      <p className="muted">{children}</p>
      {action && <div className="mt-3">{action}</div>}
    </div>
  </div>
);
/** A labelled number from real data (never a placeholder). */
export const Stat = ({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: "good" | "warn" | "bad";
}) => (
  <div className="tile px-4 py-3.5">
    <div className="eyebrow">{label}</div>
    <div className={`num mt-1.5 text-[1.6rem] font-semibold leading-none tracking-tight ${tone ? `c-${tone}` : ""}`}>{value}</div>
    {hint && <div className="muted mt-1.5 text-xs">{hint}</div>}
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
    <svg
      className={`meter-svg tone-${tone}`}
      viewBox="0 0 100 6"
      preserveAspectRatio="none"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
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

/** A workspace that is planned but not built: says honestly what it will hold and what it waits for. No fake numbers. */
export function Planned({
  title,
  icon,
  children,
  holds,
  waitsFor,
}: {
  title: string;
  icon: string;
  children: ReactNode;
  holds: string[];
  waitsFor?: string;
}) {
  return (
    <section className="card overflow-hidden" aria-label={title}>
      <div className="grid md:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="p-6 md:p-8">
          <div className="eyebrow">Next milestone</div>
          <h2 className="mt-2 text-[1.35rem] font-semibold tracking-tight">{title}</h2>
          <div className="muted mt-3 max-w-xl text-[0.93rem] leading-relaxed">{children}</div>
          {waitsFor && (
            <p className="mt-4 inline-flex items-center gap-2 rounded-full bg-[var(--warn-soft)] px-3 py-1 text-xs c-warn">
              <span aria-hidden className="dot" /> Waits for: {waitsFor}
            </p>
          )}
        </div>
        <div className="border-t border-[var(--line)] bg-[var(--panel-2)] p-6 md:border-l md:border-t-0">
          <div
            className="mb-3 grid h-10 w-10 place-items-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] ring-1 ring-[var(--accent-line)]"
            aria-hidden
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d={icon} />
            </svg>
          </div>
          <h3 className="eyebrow mb-2">It will hold</h3>
          <ul className="space-y-1.5 text-sm">
            {holds.map((h) => (
              <li key={h} className="flex gap-2">
                <span aria-hidden className="mt-[0.55rem] h-1 w-1 shrink-0 rounded-full bg-[var(--faint)]" />
                {h}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
