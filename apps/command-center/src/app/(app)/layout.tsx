import { withApp } from "@/lib/runtime";
import { logout } from "@/lib/actions";
import { DemoBadge } from "@/components/ui";
import { MainNav } from "@/components/nav";
import { brandContext } from "@/lib/brands";
import { setBrandAction } from "@/lib/brand-actions";

export const dynamic = "force-dynamic";

const PLANNED = [
  ["Sales", "R2"],
  ["Research", "R2"],
  ["Projects", "R2"],
  ["Marketing", "R4"],
  ["Knowledge", "R4"],
  ["Events", "R4"],
  ["Finance", "R4"],
] as const;

function Mark({ small }: { small?: boolean }) {
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center rounded-[9px] bg-[var(--lime)] font-semibold tracking-tight text-[var(--brand-ink)] ${small ? "h-8 w-8 text-[0.8rem]" : "h-9 w-9 text-[0.85rem]"}`}
    >
      A
    </span>
  );
}
function Brand() {
  return (
    <div className="flex items-center gap-3 px-2.5">
      <Mark />
      <div className="leading-tight">
        <div className="text-[0.95rem] font-semibold tracking-tight">Command Center</div>
        <div className="font-mono text-[0.62rem] uppercase tracking-[0.12em] text-[var(--side-faint)]">AAF · Company OS</div>
      </div>
    </div>
  );
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { pending, hasDemo, email, brands, brandId } = await withApp(async (app) => {
    const bc = await brandContext(app);
    return {
      pending: (await app.store.listApprovals(app.workspaceId, "awaiting_approval")).length,
      hasDemo: (await app.store.listInbox(app.workspaceId)).some((i) => i["isDemo"]),
      email: app.user.email,
      brands: bc.brands.map((b) => ({ id: String(b["id"]), name: String(b["name"]), kind: String(b["kind"]) })),
      brandId: String(bc.brand["id"]),
    };
  });
  const initial = (email ?? "?").slice(0, 1).toUpperCase();
  return (
    <div className="min-h-screen md:flex">
      {/* desktop sidebar: the wrapper carries the colour to the bottom of long pages, the aside stays in view */}
      <div className="sidebar hidden w-64 shrink-0 md:block">
        <aside className="sticky top-0 flex h-screen flex-col overflow-y-auto px-3 pb-4 pt-5">
          <Brand />
          <nav aria-label="Main" className="mt-8 flex-1">
            <MainNav pending={pending} />
          </nav>
          <details className="mt-4 text-xs">
            <summary className="px-2.5 text-[var(--side-faint)]">Planned (not built)</summary>
            <ul className="mt-1.5 space-y-1 px-2.5">
              {PLANNED.map(([n, r]) => (
                <li key={n} className="text-[var(--side-faint)]" aria-disabled="true">
                  {n} <span className="font-mono">{r}</span>
                </li>
              ))}
            </ul>
          </details>
        </aside>
      </div>

      <div className="min-w-0 flex-1">
        <header className="topbar sticky top-0 z-20 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-2.5 md:flex-nowrap md:px-10">
          {/* on phones the Main navigation is this menu: the landmark stays visible while its links fold away */}
          <nav aria-label="Main" className="md:hidden">
            <details className="relative">
              <summary className="flex min-h-11 list-none items-center gap-2.5" aria-label="Menu">
                <Mark small />
                <span className="text-sm font-semibold">Menu</span>
                {pending > 0 && <span className="count num">{pending}</span>}
              </summary>
              <div className="menu-panel absolute left-0 top-12 z-30 w-72 p-3 pl-4">
                <MainNav pending={pending} onNavigate />
              </div>
            </details>
          </nav>
          {/* brand switcher: every list, new script and post follows the selected brand */}
          <div className="order-last flex w-full min-w-0 items-center gap-2 md:order-none md:w-auto">
            <span className="eyebrow hidden lg:inline">Brand</span>
            <div className="brand-switch" role="group" aria-label="Brand">
              {brands.map((b) => (
                <form key={b.id} action={setBrandAction}>
                  <input type="hidden" name="brandId" value={b.id} />
                  <button type="submit" aria-pressed={b.id === brandId} title={b.kind === "company" ? "Company brand" : "Personal brand"}>
                    <span aria-hidden className="brand-dot" data-kind={b.kind} />
                    {b.name}
                  </button>
                </form>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-3 text-xs">
            {hasDemo && <DemoBadge />}
            <span className="muted hidden sm:inline">{email}</span>
            <span
              aria-hidden
              className="grid h-8 w-8 place-items-center rounded-full bg-[var(--brand-ink)] text-xs font-semibold text-[var(--lime)]"
            >
              {initial}
            </span>
            <form action={logout}>
              <button className="btn btn-sm" type="submit">
                Sign out
              </button>
            </form>
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1400px] px-4 py-7 md:px-10 md:py-9">{children}</main>
      </div>
    </div>
  );
}
