import { withApp } from "@/lib/runtime";
import { logout } from "@/lib/actions";
import { DemoBadge } from "@/components/ui";
import { MainNav } from "@/components/nav";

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

function Brand() {
  return (
    <div className="flex items-center gap-2.5 px-2.5">
      <span
        aria-hidden
        className="grid h-8 w-8 place-items-center rounded-lg bg-[var(--ink)] text-[0.7rem] font-bold tracking-wider text-[var(--bg)]"
      >
        AAF
      </span>
      <div className="leading-tight">
        <div className="text-sm font-semibold">Command Center</div>
        <div className="faint text-xs">Company OS</div>
      </div>
    </div>
  );
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { pending, hasDemo, email, role } = await withApp(async (app) => ({
    pending: (await app.store.listApprovals(app.workspaceId, "awaiting_approval")).length,
    hasDemo: (await app.store.listInbox(app.workspaceId)).some((i) => i["isDemo"]),
    email: app.user.email,
    role: app.role,
  }));
  const initial = (email ?? "?").slice(0, 1).toUpperCase();
  return (
    <div className="min-h-screen md:flex">
      {/* desktop sidebar */}
      <aside className="sidebar sticky top-0 hidden h-screen w-60 shrink-0 flex-col overflow-y-auto px-3 py-4 md:flex">
        <Brand />
        <nav aria-label="Main" className="mt-6 flex-1">
          <MainNav pending={pending} />
        </nav>
        <details className="mt-4 text-xs">
          <summary className="faint px-2.5">Planned (not built)</summary>
          <ul className="mt-1.5 space-y-1 px-2.5">
            {PLANNED.map(([n, r]) => (
              <li key={n} className="faint" aria-disabled="true">
                {n} <span className="font-mono">{r}</span>
              </li>
            ))}
          </ul>
        </details>
      </aside>

      <div className="min-w-0 flex-1">
        {/* top bar; on phones it also holds the menu */}
        <header className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-[var(--line)] bg-[color-mix(in_srgb,var(--bg)_85%,transparent)] px-4 py-2.5 backdrop-blur md:px-8">
          {/* on phones the Main navigation is this menu: the landmark stays visible while its links fold away */}
          <nav aria-label="Main" className="md:hidden">
            <details className="relative">
              <summary className="flex list-none items-center gap-2" aria-label="Menu">
                <span
                  aria-hidden
                  className="grid h-8 w-8 place-items-center rounded-lg bg-[var(--ink)] text-[0.65rem] font-bold text-[var(--bg)]"
                >
                  AAF
                </span>
                <span className="text-sm font-semibold">Menu</span>
                {pending > 0 && <span className="count num">{pending}</span>}
              </summary>
              <div className="card absolute left-0 top-11 z-30 w-64 p-3">
                <MainNav pending={pending} onNavigate />
              </div>
            </details>
          </nav>
          <div className="hidden md:block" />
          <div className="flex items-center gap-3 text-xs">
            {hasDemo && <DemoBadge />}
            <span className="muted hidden sm:inline">
              {email} · {role}
            </span>
            <span
              aria-hidden
              className="grid h-7 w-7 place-items-center rounded-full bg-[var(--accent-soft)] text-xs font-semibold text-[var(--accent)]"
            >
              {initial}
            </span>
            <form action={logout}>
              <button className="btn" type="submit">
                Sign out
              </button>
            </form>
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1320px] px-4 py-6 md:px-8 md:py-8">{children}</main>
      </div>
    </div>
  );
}
