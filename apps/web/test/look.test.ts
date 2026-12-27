import { describe, expect, it } from "vitest";
import {
  contrast,
  DARK_PAGE,
  DEFAULT_LOOK,
  LIGHT_PAGE,
  movePage,
  PAGE_IDS,
  PAGES,
  parseLook,
  readableOn,
  sidebarOf,
  styleOf,
  SWATCHES,
  tabTitle,
  timerText,
  textOn,
} from "../src/look.js";

describe("a saved look", () => {
  it("keeps the first day of a week only if there is such a day", () => {
    const firstDay = (value: unknown) => parseLook(JSON.stringify({ firstDay: value })).firstDay;
    expect([0, 6, 7, -1, "0", null].map(firstDay)).toEqual([0, 6, 1, 1, 1, 1]);
    expect(parseLook(JSON.stringify({ workWeek: true })).workWeek).toBe(true);
    expect(parseLook("{}").workWeek).toBe(false);
  });

  it("falls back when it is missing or broken", () => {
    for (const saved of [null, "", "{", "null", "3", "[]", "{}"]) expect(parseLook(saved)).toEqual(DEFAULT_LOOK);
  });

  it("keeps what is valid and drops the rest", () => {
    const saved = {
      theme: "toString",
      button: "red;}",
      highlight: "#123ABC",
      order: ["reports", "gone"],
      hidden: ["x"],
      starred: "reports",
    };
    expect(parseLook(JSON.stringify(saved))).toEqual({
      ...DEFAULT_LOOK,
      highlight: "#123ABC",
      order: ["reports", ...PAGE_IDS.filter((id) => id !== "reports")],
    });
  });

  it("survives being saved", () => {
    const look = {
      ...DEFAULT_LOOK,
      theme: "dark" as const,
      collapsed: true,
      hidden: ["reports" as const],
      starred: ["timesheet" as const],
    };
    expect(parseLook(JSON.stringify(look))).toEqual(look);
  });
});

describe("the sidebar", () => {
  const OWNER = ["people.manage"];
  const names = (look: object, permissions = OWNER) =>
    sidebarOf({ ...DEFAULT_LOOK, ...look }, permissions).map(({ name, pages }) => [name, ...pages]);

  it("groups every page", () => {
    expect(names({})).toEqual([
      ["Track", "timesheet"],
      ["Insights", "review", "reports", "dashboards"],
      ["Plan", "forecast"],
      ["Manage", "clients", "projects", "tasks", "team", "audit", "devices"],
    ]);
  });

  it("puts stars first, and leaves out hidden pages and empty groups", () => {
    const shown = names({ starred: ["reports"], hidden: ["forecast"] });
    expect(shown.slice(0, 3)).toEqual([
      ["Starred", "reports"],
      ["Track", "timesheet"],
      ["Insights", "review", "dashboards"],
    ]);
    expect(shown.map(([name]) => name)).not.toContain("Plan");
  });

  it("leaves out pages the person may not open", () => {
    expect(names({}, []).flat()).not.toContain("team");
    expect(names({ starred: ["team"] }, []).flat()).not.toContain("Starred");
  });

  it("keeps a look saved before there were more pages", () => {
    const { order } = parseLook(JSON.stringify({ ...DEFAULT_LOOK, order: ["timesheet", "reports"] }));
    expect(order.slice(0, 2)).toEqual(["timesheet", "reports"]);
    expect([...order].sort()).toEqual(Object.keys(PAGES).sort());
  });

  it("moves pages one place within their group, without losing any", () => {
    const order = movePage(DEFAULT_LOOK, "reports", -1);
    expect(names({ order })[1]).toEqual(["Insights", "reports", "review", "dashboards"]);
    expect([...order].sort()).toEqual([...PAGE_IDS].sort());
    expect(movePage(DEFAULT_LOOK, "timesheet", -1)).toEqual(PAGE_IDS);
    const starred = { ...DEFAULT_LOOK, starred: ["timesheet" as const, "team" as const] };
    expect(names({ ...starred, order: movePage(starred, "team", -1) })[0]).toEqual(["Starred", "team", "timesheet"]);
  });
});

describe("colors", () => {
  it("measures contrast", () => {
    expect(contrast("#ffffff", "#000000")).toBeCloseTo(21);
    expect(contrast("#777777", "#777777")).toBe(1);
  });

  it("keep text readable whatever is chosen", () => {
    for (let red = 0; red < 256; red += 51)
      for (let green = 0; green < 256; green += 51)
        for (let blue = 0; blue < 256; blue += 51) {
          const color = `#${[red, green, blue].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
          expect(contrast(color, textOn(color))).toBeGreaterThanOrEqual(4.5);
          expect(contrast(readableOn(color, LIGHT_PAGE), LIGHT_PAGE)).toBeGreaterThanOrEqual(4.5);
          expect(contrast(readableOn(color, DARK_PAGE), DARK_PAGE)).toBeGreaterThanOrEqual(4.5);
        }
  });

  it("are ready-made and different, with the default among them", () => {
    const colors = SWATCHES.map(([, color]) => color);
    expect(new Set(colors).size).toBe(colors.length);
    expect(colors).toContain(DEFAULT_LOOK.button);
    expect(colors).toContain(DEFAULT_LOOK.highlight);
  });

  it("use dark text on mint and white on teal", () => {
    expect(textOn(DEFAULT_LOOK.button)).toBe("#000000");
    expect(textOn("#0f766e")).toBe("#ffffff");
  });

  it("set light, dark, or both", () => {
    expect(styleOf(DEFAULT_LOOK)["color-scheme"]).toBe("light dark");
    expect(styleOf({ ...DEFAULT_LOOK, theme: "dark" })["color-scheme"]).toBe("dark");
  });
});

describe("the browser tab", () => {
  it("names the page", () => {
    expect(tabTitle("reports")).toBe("Reports · Kavri");
    expect(tabTitle("profile")).toBe("Profile · Kavri");
  });

  it("points out a timer that ran very long", () => {
    expect(timerText(4 * 3_600_000)).toBe("4h 00m");
    expect(timerText(6 * 3_600_000)).toBe("Long: 6h 00m");
  });

  it("puts a running timer first", () => {
    expect(tabTitle("timesheet", "1h 05m")).toBe("1h 05m · Timesheet · Kavri");
  });
});
