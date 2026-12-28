import { formatDuration, LONG_MS } from "@kavri/core";
import { MONDAY } from "./week.js";

/** How the page looks and what the sidebar shows. Kept in this browser. */
interface Page {
  name: string;
  group: "Track" | "Insights" | "Plan" | "Manage";
  /** Only shown to people who may do this. */
  needs?: string;
}
export type PageId =
  | "timesheet"
  | "review"
  | "reports"
  | "dashboards"
  | "forecast"
  | "clients"
  | "projects"
  | "tasks"
  | "team"
  | "audit"
  | "devices";
export const PAGES: Record<PageId, Page> = {
  timesheet: { name: "Timesheet", group: "Track" },
  review: { name: "Review", group: "Insights" },
  reports: { name: "Reports", group: "Insights" },
  dashboards: { name: "Dashboards", group: "Insights" },
  forecast: { name: "Forecast", group: "Plan" },
  clients: { name: "Clients", group: "Manage" },
  projects: { name: "Projects", group: "Manage" },
  tasks: { name: "Tasks", group: "Manage" },
  team: { name: "Team", group: "Manage", needs: "people.manage" },
  audit: { name: "Audit log", group: "Manage", needs: "people.manage" },
  devices: { name: "Devices", group: "Manage" },
};
export const PAGE_IDS = Object.keys(PAGES) as PageId[];

const OTHER_PLACES: Record<string, string> = { settings: "Settings", profile: "Profile" };

/** How long a timer has run, for the browser tab. One that ran very long says so. */
export const timerText = (ms: number) => `${ms >= LONG_MS ? "Long: " : ""}${formatDuration(Math.max(0, ms))}`;

/** What the browser tab says. A running timer comes first, so it shows while another tab is open. */
export function tabTitle(place: string, timer?: string): string {
  const page = PAGES[place as PageId]?.name ?? OTHER_PLACES[place];
  return [timer, page, "Kavri"].filter(Boolean).join(" · ");
}

export type Theme = "system" | "light" | "dark";
export const THEMES: Record<Theme, string> = { system: "Match system", light: "Light", dark: "Dark" };

export interface Look {
  theme: Theme;
  /** Main buttons, as #rrggbb. */
  button: string;
  /** The timer, the selected view, and what is chosen in the sidebar, as #rrggbb. */
  highlight: string;
  order: PageId[];
  hidden: PageId[];
  starred: PageId[];
  /** The sidebar shows only icons. Phones ignore it. */
  collapsed: boolean;
  /** The day a week starts on, as `getDay` counts, so Sunday is 0. */
  firstDay: number;
  /** The timesheet leaves out weekend days without time. */
  workWeek: boolean;
}

const MINT = "#2cc5a7";

export const DEFAULT_LOOK: Look = {
  theme: "system",
  button: MINT,
  highlight: MINT,
  order: PAGE_IDS,
  hidden: [],
  starred: [],
  collapsed: false,
  firstDay: MONDAY,
  workWeek: false,
};

export const SWATCHES: readonly (readonly [string, string])[] = [
  ["Mint", MINT],
  ["Teal", "#0f766e"],
  ["Green", "#188433"],
  ["Orange", "#cf4a00"],
  ["Blue", "#2563eb"],
  ["Purple", "#7c3aed"],
  ["Pink", "#be185d"],
  ["Gray", "#475569"],
];

const isColor = (value: unknown): value is string => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);

/** Reads a saved look. Anything missing, or from another version, falls back to the default. */
export function parseLook(saved: string | null): Look {
  let raw: unknown;
  try {
    raw = JSON.parse(saved ?? "");
  } catch {
    return DEFAULT_LOOK;
  }
  if (typeof raw !== "object" || raw === null) return DEFAULT_LOOK;
  const look = raw as Record<string, unknown>;
  const pages = (value: unknown) =>
    Array.isArray(value)
      ? PAGE_IDS.filter((id) => value.includes(id)).sort((a, b) => value.indexOf(a) - value.indexOf(b))
      : [];
  const order = pages(look.order);
  return {
    theme:
      typeof look.theme === "string" && Object.hasOwn(THEMES, look.theme) ? (look.theme as Theme) : DEFAULT_LOOK.theme,
    button: isColor(look.button) ? look.button : DEFAULT_LOOK.button,
    highlight: isColor(look.highlight) ? look.highlight : DEFAULT_LOOK.highlight,
    // Pages added since then go last.
    order: [...order, ...PAGE_IDS.filter((id) => !order.includes(id))],
    hidden: pages(look.hidden),
    starred: pages(look.starred),
    collapsed: look.collapsed === true,
    firstDay: [0, 1, 2, 3, 4, 5, 6].includes(look.firstDay as number) ? (look.firstDay as number) : DEFAULT_LOOK.firstDay,
    workWeek: look.workWeek === true,
  };
}

export interface SidebarGroup {
  name: string;
  pages: PageId[];
}

export const mayOpen = (id: PageId, permissions: readonly string[]) => {
  const { needs } = PAGES[id];
  return needs === undefined || permissions.includes(needs);
};

const sectionOf = (id: PageId, { starred }: Pick<Look, "starred">) => (starred.includes(id) ? "Starred" : PAGES[id].group);

/** Starred pages first, then each group, in the order the person chose. */
export function sidebarOf(look: Pick<Look, "order" | "hidden" | "starred">, permissions: readonly string[]): SidebarGroup[] {
  const groups = new Map<string, PageId[]>([["Starred", []]]);
  for (const id of look.order) {
    if (look.hidden.includes(id) || !mayOpen(id, permissions)) continue;
    const name = sectionOf(id, look);
    groups.set(name, [...(groups.get(name) ?? []), id]);
  }
  return [...groups].filter(([, pages]) => pages.length > 0).map(([name, pages]) => ({ name, pages }));
}

/** The page next to this one in its part of the sidebar. */
export function neighborOf(look: Look, id: PageId, by: -1 | 1): PageId | undefined {
  const section = look.order.filter((other) => sectionOf(other, look) === sectionOf(id, look));
  return section[section.indexOf(id) + by];
}

/** Swaps a page with its neighbor, so each press moves it one place on screen. */
export function movePage(look: Look, id: PageId, by: -1 | 1): PageId[] {
  const other = neighborOf(look, id, by);
  return look.order.map((page) => (other === undefined ? page : page === id ? other : page === other ? id : page));
}

const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

function luminance(hex: string): number {
  const [red, green, blue] = channels(hex).map((value) => {
    const part = value / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}

/** WCAG contrast, from 1 to 21. */
export function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
}

const WHITE = "#ffffff";
const BLACK = "#000000";
/**
 * Backgrounds that colored text and outlines have to stand out from. Of the page and the cards on it, these are the
 * harder one in each theme: `--page` when light, `--surface` when dark. Keep them the same as in style.css.
 */
export const LIGHT_PAGE = "#f6f7f6";
export const DARK_PAGE = "#1a1b1b";

/** White or black, whichever can be read on this color. White wins when both can. */
export function textOn(color: string): string {
  const white = contrast(color, WHITE);
  return white >= 4.5 || white >= contrast(color, BLACK) ? WHITE : BLACK;
}

/** The same color, made darker or lighter until it can be read on the page. */
export function readableOn(color: string, page: string): string {
  const toward = channels(textOn(page));
  for (let step = 0; step <= 20; step++) {
    const mixed = `#${channels(color)
      .map((value, index) => Math.round(value + ((toward[index]! - value) * step) / 20))
      .map((value) => value.toString(16).padStart(2, "0"))
      .join("")}`;
    // A little extra, because the text also sits on tinted backgrounds.
    if (contrast(mixed, page) >= 5.5) return mixed;
  }
  return textOn(page);
}

/** Style values for the page, worked out so any chosen color stays readable. */
export function styleOf({ theme, button, highlight }: Look): Record<string, string> {
  return {
    "color-scheme": theme === "system" ? "light dark" : theme,
    "--button": button,
    "--on-button": textOn(button),
    "--highlight": highlight,
    "--on-highlight": textOn(highlight),
    "--highlight-ink": `light-dark(${readableOn(highlight, LIGHT_PAGE)}, ${readableOn(highlight, DARK_PAGE)})`,
  };
}
