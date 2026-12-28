import type { PageId } from "./look.js";

const PATHS = {
  timesheet: "M10 2.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zM10 6v4.3l2.8 1.7",
  review: "M10 2.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zM6.8 10.2l2.2 2.2 4.3-4.6",
  dashboards: "M3 3h6v8H3zM11 3h6v4h-6zM11 9h6v8h-6zM3 13h6v4H3z",
  forecast: "M3 5h8M6 10h9M9 15h8",
  clients: "M4 17V4h8v13M12 9h4v8M2.5 17h15M7 7.5h2M7 10.5h2M7 13.5h2",
  projects: "M2.5 5.5h5l1.7 2h8.3v8.5h-15z",
  tasks: "M8 5h9M8 10h9M8 15h9M3 5l1 1 1.8-2M3 10l1 1 1.8-2M3 15l1 1 1.8-2",
  team: "M7.5 4a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6zM2.5 16.5c0-3 2.2-4.7 5-4.7s5 1.7 5 4.7M13 4.3a2.7 2.7 0 0 1 0 5.1M14.5 12c1.9.6 3 2.1 3 4.5",
  audit: "M5 2.5h7l3.5 3.5v11.5H5zM12 2.5V6h3.5M7.5 9.5h5.5M7.5 12h5.5M7.5 14.5h3",
  devices: "M3 4h14v9.5H3zM7.5 17h5M10 13.5V17",
  reports: "M4 17V11M10 17V3.5M16 17V7.5",
  settings:
    "M10 7.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6zM10 2.5v2.2M10 15.3v2.2M2.5 10h2.2M15.3 10h2.2M4.7 4.7l1.6 1.6M13.7 13.7l1.6 1.6M15.3 4.7l-1.6 1.6M6.3 13.7l-1.6 1.6",
  collapse: "M3 4h14v12H3zM8 4v12M14 8l-2 2 2 2",
  expand: "M3 4h14v12H3zM8 4v12M12 8l2 2-2 2",
  star: "M10 2.8l2.2 4.6 5 .7-3.6 3.5.9 5L10 14.2l-4.5 2.4.9-5L2.8 8.1l5-.7z",
  search: "M9 3a6 6 0 1 0 0 12A6 6 0 0 0 9 3zM13.4 13.4L17 17",
  play: "M6 3.8l10 6.2-10 6.2z",
  stop: "M5 5h10v10H5z",
  profile: "M10 3.5a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4zM3.8 17c.5-3 3-4.6 6.2-4.6s5.7 1.6 6.2 4.6",
  enter: "M16 5v5.500H5M8.5 7L5 10.500l3.5 3.5",
  empty: "M3 11l2.5-6.500h9L17 11v5H3zM3 11h4l1 2h4l1-2h4",
  add: "M10 4v12M4 10h12",
  up: "M10 16V4M5 9l5-5 5 5",
  down: "M10 4v12M5 11l5 5 5-5",
} satisfies Record<PageId, string> & Record<string, string>;

export type IconName = keyof typeof PATHS;

export function Icon({ name, filled = false }: { name: IconName; filled?: boolean }) {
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

/** Points down once what it belongs to is open, which the button around it says with `aria-expanded`. */
export const Chevron = ({ size = 14 }: { size?: number }) => (
  <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden="true">
    <path d="M7.5 5l5 5-5 5" />
  </svg>
);
