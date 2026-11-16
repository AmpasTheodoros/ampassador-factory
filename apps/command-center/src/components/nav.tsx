"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

/** Sidebar navigation: grouped, with icons, the current page marked (aria-current) and the approvals count. */
const ICON: Record<string, string> = {
  overview: "M4 13h6V4H4zM14 20h6v-9h-6zM4 20h6v-4H4zM14 4v4h6V4z",
  factory: "M4 20V9l5 3V9l5 3V5h6v15zM8 16h.01M12 16h.01M16 16h.01",
  network: "M12 5a2 2 0 1 0 0 .01M5 18a2 2 0 1 0 0 .01M19 18a2 2 0 1 0 0 .01M12 7v4m0 0-6 5m6-5 6 5",
  inbox: "M4 13l2.5-7h11L20 13v6H4zM4 13h4.5l1 2h5l1-2H20",
  approvals: "M9 12l2 2 4-4M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z",
  publishing: "M4 5h16v14H4zM4 9h16M9 3v4m6-4v4",
  operations: "M4 12h4l2-5 4 10 2-5h4",
  agents: "M8 4h8v5H8zM6 9h12v9a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2zM10 13h.01M14 13h.01",
  analytics: "M5 20V10m7 10V4m7 16v-7",
  settings:
    "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
};
export const NAV_GROUPS: { label: string; items: [string, string, string][] }[] = [
  {
    label: "Today",
    items: [
      ["/overview", "Overview", "overview"],
      ["/inbox", "Inbox", "inbox"],
      ["/approvals", "Approvals", "approvals"],
    ],
  },
  {
    label: "Content",
    items: [
      ["/factory", "Content Factory", "factory"],
      ["/publishing", "Publishing", "publishing"],
      ["/analytics", "Analytics", "analytics"],
    ],
  },
  { label: "Relationships", items: [["/network", "Network", "network"]] },
  {
    label: "System",
    items: [
      ["/operations", "Operations", "operations"],
      ["/agents", "Agents", "agents"],
      ["/settings", "Settings", "settings"],
    ],
  },
];

export function Icon({ name, size = 17 }: { name: string; size?: number }) {
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={ICON[name] ?? ""} />
    </svg>
  );
}

export function MainNav({ pending, onNavigate }: { pending: number; onNavigate?: boolean }) {
  const path = usePathname() ?? "";
  return (
    <div className="space-y-6">
      {NAV_GROUPS.map((g) => (
        <div key={g.label}>
          <div className="eyebrow mb-2 px-2.5">{g.label}</div>
          <ul className="space-y-0.5">
            {g.items.map(([href, label, icon]) => {
              const active = path === href || path.startsWith(href + "/");
              return (
                <li key={href}>
                  <Link
                    href={href}
                    // every page here is dynamic: a prefetch is a full server render and counts against the per-user rate limit
                    prefetch={false}
                    className="nav-link"
                    aria-current={active ? "page" : undefined}
                    // in the phone menu, choosing a page closes the menu (client navigation keeps the layout mounted)
                    onClick={onNavigate ? (e) => e.currentTarget.closest("details")?.removeAttribute("open") : undefined}
                  >
                    <Icon name={icon} />
                    <span>{label}</span>
                    {label === "Approvals" && pending > 0 ? (
                      <span className="count num" aria-label={`${pending} pending`}>
                        {pending}
                      </span>
                    ) : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** Studio steps of the Content Factory, as tabs with the current step marked. */
export function StudioTabs({ steps, counts }: { steps: readonly (readonly [string, string])[]; counts: Record<string, number> }) {
  const path = usePathname() ?? "";
  return (
    <nav aria-label="Studio" className="tabs mb-7">
      {steps.map(([k, label], i) => {
        const active = path.startsWith(`/factory/${k}`);
        return (
          <Link key={k} href={`/factory/${k}`} prefetch={false} className="tab" aria-current={active ? "page" : undefined}>
            <span className="step num">{i + 1}</span>
            {label}
            {counts[k] ? <span className="tab-count num">{counts[k]}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}
