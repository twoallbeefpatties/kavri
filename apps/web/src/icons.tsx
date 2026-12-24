import type { PageId } from "./look.js";

const PATHS = {
  timesheet: "M10 2.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zM10 6v4.3l2.8 1.7",
  timeoff: "M3 5h14v12H3zM3 8.6h14M7 3v3.2M13 3v3.2M8.2 11.2l3.6 3.4M11.8 11.2l-3.6 3.4",
  review: "M10 2.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zM6.8 10.2l2.2 2.2 4.3-4.6",
  dashboards: "M3 3h6v8H3zM11 3h6v4h-6zM11 9h6v8h-6zM3 13h6v4H3z",
  forecast: "M3 5h8M6 10h9M9 15h8",
  clients: "M4 17V4h8v13M12 9h4v8M2.5 17h15M7 7.5h2M7 10.5h2M7 13.5h2",
  projects: "M2.5 5.5h5l1.7 2h8.3v8.5h-15z",
  tasks: "M8 5h9M8 10h9M8 15h9M3 5l1 1 1.8-2M3 10l1 1 1.8-2M3 15l1 1 1.8-2",
  team: "M7.5 4a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6zM2.5 16.5c0-3 2.2-4.7 5-4.7s5 1.7 5 4.7M13 4.3a2.7 2.7 0 0 1 0 5.1M14.5 12c1.9.6 3 2.1 3 4.5",
  devices: "M3 4h14v9.5H3zM7.5 17h5M10 13.5V17",
  reports: "M4 17V11M10 17V3.5M16 17V7.5",
  customize: "M5 3v6M5 13v4M10 3v2M10 9v8M15 3v8M15 15v2M3 11h4M8 7h4M13 13h4",
  settings:
    "M10 7.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6zM10 2.5v2.2M10 15.3v2.2M2.5 10h2.2M15.3 10h2.2M4.7 4.7l1.6 1.6M13.7 13.7l1.6 1.6M15.3 4.7l-1.6 1.6M6.3 13.7l-1.6 1.6",
  collapse: "M3 4h14v12H3zM8 4v12M14 8l-2 2 2 2",
  expand: "M3 4h14v12H3zM8 4v12M12 8l2 2-2 2",
  star: "M10 2.8l2.2 4.6 5 .7-3.6 3.5.9 5L10 14.2l-4.5 2.4.9-5L2.8 8.1l5-.7z",
  add: "M10 4v12M4 10h12",
  up: "M10 16V4M5 9l5-5 5 5",
  down: "M10 4v12M5 11l5 5 5-5",
} satisfies Record<PageId, string> & Record<string, string>;

export function Icon({ name, filled = false }: { name: keyof typeof PATHS; filled?: boolean }) {
  return (
    <svg aria-hidden="true" className="line-icon" width="17" height="17" viewBox="0 0 20 20">
      <path
        d={PATHS[name]}
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
