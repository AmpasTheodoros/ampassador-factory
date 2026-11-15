import { FactoryStore, TEMPLATES, SCENES, StyleParams, template } from "@aaf/factory";
import { withApp } from "@/lib/runtime";
import { Badge, Card, Empty } from "@/components/ui";
import { saveStyleAction, addDemoScreenAction } from "@/lib/factory-actions";

export const dynamic = "force-dynamic";

const FONTS = ["Arial", "Segoe UI", "Georgia", "Verdana", "Trebuchet MS"] as const;

/**
 * A static layout preview drawn from the style's own parameters (the real frames come from the renderer).
 * SVG presentation attributes carry the colours: the app's CSP ignores inline style attributes.
 */
function Preview({ p, label }: { p: StyleParams; label: string }) {
  const [w, h] = ({ "9:16": [90, 160], "1:1": [120, 120], "4:5": [112, 140], "16:9": [192, 108] } as const)[p.aspect];
  const cardTop = h * 0.26;
  const cardH = h * 0.38;
  const line = Math.max(8, w * 0.085);
  const capY = p.captions === "middle" ? h * 0.52 : h * 0.8;
  return (
    <svg
      role="img"
      aria-label={`${label} preview`}
      viewBox={`0 0 ${w} ${h}`}
      width={p.aspect === "16:9" ? 192 : 108}
      height={Math.round(((p.aspect === "16:9" ? 192 : 108) * h) / w)}
      className="shrink-0 self-start overflow-hidden rounded-lg border border-[var(--line)] shadow-sm"
      fontFamily={p.font}
    >
      <rect width={w} height={h} fill={p.background} />
      <rect width={w * 0.45} height="2.5" fill={p.accent} />
      <rect x={w * 0.08} y={cardTop} width={w * 0.84} height={cardH} rx="4" fill={p.surface} />
      <rect x={w * 0.08} y={cardTop - 5} width={w * 0.3} height="3" rx="1.5" fill={p.accent} />
      <text x={w * 0.14} y={cardTop + cardH * 0.36} fontSize={line} fontWeight="700" fill={p.text}>
        What we built
      </text>
      <text x={w * 0.14} y={cardTop + cardH * 0.36 + line * 1.15} fontSize={line} fontWeight="700" fill={p.text}>
        in one line
      </text>
      {p.density >= 2 && <rect x={w * 0.14} y={cardTop + cardH * 0.8} width={w * 0.5} height="3.5" rx="1.75" fill={p.accent} opacity="0.85" />}
      {p.captions !== "off" && (
        <text x={w / 2} y={capY} textAnchor="middle" fontSize={Math.max(6, w * 0.065)} fontWeight="700" fill={p.text}>
          captions here
        </text>
      )}
    </svg>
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
            <li key={t.id} className="flex flex-col rounded-xl border border-[var(--line)] bg-[var(--panel)] p-4 transition-shadow hover:shadow-md" data-style={t.id}>
              <div className="flex gap-3">
                <Preview p={t.defaults} label={t.name} />
                <div className="min-w-0 text-sm">
                  <div className="mb-1.5 font-semibold">{t.name}</div>
                  {t.renderer ? <Badge tone="good" dot>renders now</Badge> : <Badge tone="warn" dot>not available yet</Badge>}
                  <p className="muted mt-1 text-xs">{t.description}</p>
                  {!t.renderer && <p className="mt-1 text-xs c-warn">Waiting for: {t.blockedBy}. It is never replaced by another style.</p>}
                  {t.renderer && t.requires && <p className="muted mt-1 text-xs">Needs: {t.requires}.</p>}
                  {t.id === "cinematic_3d" && (
                    <p className="muted mt-1 text-xs" data-cinematic-scenes>
                      Scene templates: {Object.values(SCENES).map((s) => s.name).join(", ")}. Shots, camera moves, lens, light and render
                      quality are chosen per video in Production. New scenes are added only as reviewed code, never from a prompt.
                    </p>
                  )}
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

      <section id="saas-demo">
        <Card title="SaaS Demo screens">
          <p className="muted mb-3 text-xs">
            Upload real screenshots of your product (PNG, JPEG or WebP, up to 4 MB). Mark the area the camera should push in on and
            the cursor should click, and give it a short callout. Screenshots are stored privately; scene 1 uses screenshot 1, and
            so on. Choose the saved style in Production.
          </p>
          {saved.filter((s) => s["baseTemplate"] === "saas_demo").map((s) => {
            const p = StyleParams.parse(s["params"]);
            return (
              <div key={String(s["id"])} className="mb-3 text-sm" data-demo-style={String(s["id"])}>
                <div className="font-medium">{String(s["name"])}</div>
                {p.demo?.screens.length ? (
                  <ol className="muted ml-4 list-decimal text-xs">
                    {p.demo.screens.map((sc, i) => (
                      <li key={i} data-demo-screen>
                        {sc.width}x{sc.height}
                        {sc.focus
                          ? ` · focus ${Math.round(sc.focus.x * 100)}%,${Math.round(sc.focus.y * 100)}% ${Math.round(sc.focus.w * 100)}x${Math.round(sc.focus.h * 100)}%`
                          : " · no focus (slow pan)"}
                        {sc.callout ? ` · "${sc.callout}"` : ""}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="muted text-xs">No screenshots yet: it cannot render until it has one.</p>
                )}
              </div>
            );
          })}
          <form action={addDemoScreenAction} className="grid gap-2 text-sm md:grid-cols-2">
            <label className="block text-xs">
              Add to
              <select name="styleId" className="field" defaultValue={String(saved.find((s) => s["baseTemplate"] === "saas_demo")?.["id"] ?? "")}>
                <option value="">a new SaaS Demo style</option>
                {saved
                  .filter((s) => s["baseTemplate"] === "saas_demo")
                  .map((s) => (
                    <option key={String(s["id"])} value={String(s["id"])}>
                      {String(s["name"])}
                    </option>
                  ))}
              </select>
            </label>
            <label className="block text-xs">
              Name (new style only)
              <input name="name" className="field" placeholder="SaaS Demo (my product)" maxLength={80} />
            </label>
            <label className="block text-xs md:col-span-2">
              Screenshot
              <input name="screen" type="file" accept="image/png,image/jpeg,image/webp" required className="field" />
            </label>
            <fieldset className="grid grid-cols-4 gap-2 md:col-span-2">
              <legend className="text-xs">Focus area, in % of the screenshot (left, top, width, height)</legend>
              {(
                [
                  ["fx", "Left", 10],
                  ["fy", "Top", 10],
                  ["fw", "Width", 40],
                  ["fh", "Height", 20],
                ] as const
              ).map(([k, l, d]) => (
                <label key={k} className="block text-xs">
                  {l}
                  <input name={k} type="number" min={0} max={100} step={0.5} defaultValue={d} className="field" />
                </label>
              ))}
            </fieldset>
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" name="noFocus" value="1" /> No focus: a slow pan over the whole screen
            </label>
            <label className="block text-xs">
              Callout (optional, 48 characters)
              <input name="callout" className="field" maxLength={48} placeholder="One queue" />
            </label>
            <div className="md:col-span-2">
              <button className="btn" type="submit">
                Upload screenshot
              </button>
            </div>
          </form>
        </Card>
      </section>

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
