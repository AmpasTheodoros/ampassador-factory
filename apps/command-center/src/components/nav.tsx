"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "./icons";

export { Icon };

/** Sidebar navigation: grouped, with icons, the current page marked (aria-current) and the approvals count. */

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
      ["/brands", "Brands & accounts", "brands"],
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
            <span className="step">
              <Icon name={k} size={14} />
            </span>
            <span className="sr-only">Step {i + 1}: </span>
            {label}
            {counts[k] ? <span className="tab-count num">{counts[k]}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}
