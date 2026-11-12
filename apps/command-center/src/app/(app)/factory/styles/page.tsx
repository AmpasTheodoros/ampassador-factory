import { FactoryStore, TEMPLATES, StyleParams, template } from "@aaf/factory";
import { withApp } from "@/lib/runtime";
import { Badge, Card, Empty } from "@/components/ui";
import { saveStyleAction } from "@/lib/factory-actions";

export const dynamic = "force-dynamic";

const FONTS = ["Arial", "Segoe UI", "Georgia", "Verdana", "Trebuchet MS"] as const;

/** A static layout preview drawn from the style's own parameters (the real frames come from the renderer). */
function Preview({ p, label }: { p: StyleParams; label: string }) {
  const ratio = { "9:16": "9 / 16", "1:1": "1 / 1", "4:5": "4 / 5", "16:9": "16 / 9" }[p.aspect];
  return (
    <div
      aria-label={`${label} preview`}
      style={{ aspectRatio: ratio, background: p.background, fontFamily: p.font, width: p.aspect === "16:9" ? 220 : 124 }}
      className="relative overflow-hidden rounded-md border border-[var(--line)]"
    >
      <div style={{ background: p.accent, height: 3, width: "45%" }} />
      <div style={{ position: "absolute", left: "8%", right: "8%", top: "26%", height: "38%", background: p.surface, borderRadius: 4 }}>
        <div style={{ background: p.accent, height: 4, width: "35%", marginTop: -8 }} />
        <p style={{ color: p.text, fontWeight: 700, fontSize: 11, lineHeight: 1.2, padding: 8, margin: 0 }}>What we built, in one line</p>
        {p.density >= 2 && <div style={{ background: p.accent, opacity: 0.8, height: 5, width: "60%", marginLeft: 8 }} />}
      </div>
      {p.captions !== "off" && (
        <p
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: p.captions === "middle" ? "48%" : "74%",
            textAlign: "center",
            color: p.text,
            fontSize: 8,
            fontWeight: 700,
            margin: 0,
          }}
        >
          captions here
        </p>
      )}
    </div>
  );
}

function Dials({ d }: { d: StyleParams }) {
  return (
    <div className="grid grid-cols-2 gap-2 text-xs">
      <label>
        Aspect
        <select name="aspect" className="field" defaultValue={d.aspect}>
          {["9:16", "1:1", "4:5", "16:9"].map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
      </label>
      <label>
        Font
        <select name="font" className="field" defaultValue={d.font}>
          {FONTS.map((f) => (
            <option key={f}>{f}</option>
          ))}
        </select>
      </label>
      <label>
        Background
        <input type="color" name="background" defaultValue={d.background} className="field h-8" />
      </label>
      <label>
        Card
        <input type="color" name="surface" defaultValue={d.surface} className="field h-8" />
      </label>
      <label>
        Text
        <input type="color" name="text" defaultValue={d.text} className="field h-8" />
      </label>
      <label>
        Accent
        <input type="color" name="accent" defaultValue={d.accent} className="field h-8" />
      </label>
      <label>
        Pace ({d.pace})<input type="range" name="pace" min={0.8} max={1.3} step={0.05} defaultValue={d.pace} className="w-full" />
      </label>
      <label>
        Visual density
        <select name="density" className="field" defaultValue={String(d.density)}>
          {[1, 2, 3].map((n) => (
            <option key={n} value={n}>
              {["sparse", "balanced", "dense"][n - 1]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Captions
        <select name="captions" className="field" defaultValue={d.captions}>
          {["bottom", "middle", "off"].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
    </div>
  );
}

export default async function Styles({ searchParams }: { searchParams: Promise<{ error?: string; saved?: string }> }) {
  const sp = await searchParams;
  const saved = await withApp((app) => new FactoryStore(app.store.db).listStyles(app.workspaceId));
  return (
    <div className="space-y-4">
      {sp.error && (
        <p role="alert" className="text-sm c-bad">
          {decodeURIComponent(sp.error)}
        </p>
      )}
      {sp.saved && <p className="text-sm">Style saved. Choose it in Production.</p>}
      <Card title="Style library">
        <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {TEMPLATES.map((t) => (
            <li key={t.id} className="rounded-lg border border-[var(--line)] p-3" data-style={t.id}>
              <div className="flex gap-3">
                <Preview p={t.defaults} label={t.name} />
                <div className="min-w-0 text-sm">
                  <div className="font-semibold">{t.name}</div>
                  {t.renderer ? <Badge tone="good">renders now</Badge> : <Badge tone="warn">not available yet</Badge>}
                  <p className="muted mt-1 text-xs">{t.description}</p>
                  {!t.renderer && <p className="mt-1 text-xs c-warn">Waiting for: {t.blockedBy}. It is never replaced by another style.</p>}
                </div>
              </div>
              {t.renderer && (
                <details className="mt-3">
                  <summary className="cursor-pointer text-xs underline">Customise and save as a brand style</summary>
                  <form action={saveStyleAction} className="mt-2 space-y-2">
                    <input type="hidden" name="baseTemplate" value={t.id} />
                    <input name="name" className="field" placeholder={`${t.name} (my brand)`} maxLength={80} />
                    <Dials d={t.defaults} />
                    <button className="btn" type="submit">
                      Save style
                    </button>
                  </form>
                </details>
              )}
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Your saved styles">
        {saved.length === 0 ? (
          <Empty>No saved styles yet.</Empty>
        ) : (
          <ul className="flex flex-wrap gap-4">
            {saved.map((s) => {
              const p = StyleParams.parse(s["params"]);
              return (
                <li key={String(s["id"])} className="flex gap-2 text-sm">
                  <Preview p={p} label={String(s["name"])} />
                  <div>
                    <div className="font-medium">{String(s["name"])}</div>
                    <div className="muted text-xs">
                      based on {template(String(s["baseTemplate"]))?.name} · {p.aspect} · pace {p.pace}
                    </div>
                    {s["blueprint"] ? <div className="muted text-xs">from an authorized reference (observations only)</div> : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card title="Custom style builder (from an authorized reference)">
        <form action={saveStyleAction} className="space-y-2 text-sm">
          <input type="hidden" name="fromReference" value="1" />
          <p className="muted text-xs">
            Record what you observe in a reel you may study (yours, or one you are authorised to analyse). The result is an original
            blueprint mapped onto our own renderer. Nothing from the reference (footage, audio, text or code) is downloaded, copied or
            executed.
          </p>
          <div className="grid gap-2 md:grid-cols-2">
            <label className="text-xs">
              Base template
              <select name="baseTemplate" className="field" defaultValue="basic_motion">
                {TEMPLATES.filter((t) => t.renderer).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs">
              Name
              <input name="name" className="field" maxLength={80} />
            </label>
            <label className="text-xs">
              Reference URL
              <input name="referenceUrl" type="url" className="field" maxLength={500} />
            </label>
            <label className="text-xs">
              Cuts per minute (observed)
              <input name="cutsPerMinute" type="number" min={0} max={120} defaultValue={20} className="field" />
            </label>
            <label className="text-xs">
              Typography
              <input name="typography" className="field" maxLength={200} placeholder="bold sans, 2-4 words per line" />
            </label>
            <label className="text-xs">
              Layout
              <input name="layout" className="field" maxLength={200} />
            </label>
            <label className="text-xs">
              Motion patterns
              <input name="motion" className="field" maxLength={200} />
            </label>
            <label className="text-xs">
              Colour treatment
              <input name="colorTreatment" className="field" maxLength={200} />
            </label>
            <label className="text-xs">
              Caption placement
              <select name="captionPlacement" className="field" defaultValue="bottom">
                {["bottom", "middle", "off"].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
          </div>
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" name="bpAuthorized" value="1" /> I may study this reference
          </label>
          <button className="btn" type="submit">
            Create style blueprint
          </button>
        </form>
      </Card>
    </div>
  );
}
