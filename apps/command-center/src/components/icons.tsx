/** One stroke icon set (24px grid, 1.7 stroke), server-safe. Decorative: always aria-hidden; the label lives in text. */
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
  brands: "M4 7h16v12H4zM8 7V5h8v2M4 12h16M10 12v2h4v-2",
  // studio steps
  research: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4",
  scripts: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
  styles:
    "M12 3a9 9 0 1 0 0 18c1 0 1.5-.7 1.5-1.5 0-1.2-1-1.5-1-2.5 0-.8.7-1.5 1.5-1.5H16a5 5 0 0 0 5-5c0-4.1-4-7.5-9-7.5zM7.5 11h.01M10 7.5h.01M14.5 7.5h.01",
  production: "M4 7h11v10H4zM15 10.5 20 8v8l-5-2.5",
  calendar: "M4 6h16v14H4zM4 10h16M9 3v4m6-4v4M8 14h2m4 0h2M8 17h2",
  repurpose: "M4 9a7 7 0 0 1 12-3l3 3M20 4v5h-5M20 15a7 7 0 0 1-12 3l-3-3M4 20v-5h5",
  // actions and objects
  check: "M5 12.5l4.5 4.5L19 7.5",
  "check-circle": "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12.5l2.7 2.7L16 10",
  x: "M6 6l12 12M18 6 6 18",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  layers: "M12 4 3 9l9 5 9-5zM3 14l9 5 9-5",
  video: "M3 7h12v10H3zM15 10.5 21 8v8l-6-2.5",
  mail: "M4 6h16v12H4zM4 7l8 6 8-6",
  send: "M4 12 20 4l-5 16-3.5-6.5zM11.5 13.5 20 4",
  plus: "M12 5v14M5 12h14",
  queue: "M5 6h14M5 12h14M5 18h9",
  doc: "M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 16h5",
  arrow: "M5 12h14M13 6l6 6-6 6",
};

export function Icon({ name, size = 17, className }: { name: string; size?: number; className?: string }) {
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
      className={className}
    >
      <path d={ICON[name] ?? ""} />
    </svg>
  );
}

/** A small tile that carries a section's icon (the brand's lime tint in dark, an olive tint in light). */
export const IconTile = ({ name, size = "md" }: { name: string; size?: "sm" | "md" | "lg" }) => (
  <span aria-hidden className={`icon-tile icon-tile-${size}`}>
    <Icon name={name} size={size === "lg" ? 22 : size === "sm" ? 15 : 17} />
  </span>
);
