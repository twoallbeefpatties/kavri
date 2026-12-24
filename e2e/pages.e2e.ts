import type { Locator, Page } from "@playwright/test";
import { expect, MONDAY, test } from "./server.js";

const PAGES = ["timesheet", `timesheet/${MONDAY}`, "timeoff", "review", "reports", "dashboards", "forecast", "clients", "projects", "tasks", "team", "devices", "settings", "profile"];
const SIZES = {
  desktop: { viewport: { width: 1300, height: 900 }, colorScheme: "light" },
  phone: { viewport: { width: 390, height: 844 }, colorScheme: "light" },
  dark: { viewport: { width: 1300, height: 900 }, colorScheme: "dark" },
} as const;

for (const [name, size] of Object.entries(SIZES)) {
  test.describe(name, () => {
    test.use(size);
    for (const hash of PAGES) {
      test(`${hash} opens and does not scroll sideways`, async ({ page, open }) => {
        await open(hash);
        const { wide, room } = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth, room: document.documentElement.clientWidth }));
        expect(wide).toBeLessThanOrEqual(room);
      });
    }
  });
}

test.describe("dialogs open and close", () => {
  const button = (page: Page, name: string): Locator => page.locator("main").getByRole("button", { name, exact: true }).first();
  const DIALOGS: [string, string, (page: Page) => Locator][] = [
    ["Add time", "timesheet", (page) => button(page, "Add time")],
    ["Add time off", "timeoff", (page) => button(page, "Add time off")],
    ["Add client", "clients", (page) => button(page, "Add client")],
    ["Add project", "projects", (page) => button(page, "Add project")],
    ["Add task", "tasks", (page) => button(page, "Add task")],
    ["Add work type", "tasks", (page) => button(page, "Add work type")],
    ["Add person", "team", (page) => button(page, "Add person")],
    ["Add device", "devices", (page) => button(page, "Add device")],
    ["Rename device", "devices", (page) => button(page, "Rename")],
    ["Remove laptop?", "devices", (page) => button(page, "Remove")],
    ["Customize", "timesheet", (page) => page.getByRole("button", { name: "Customize" })],
  ];
  for (const [title, hash, opener] of DIALOGS) {
    test(title, async ({ page, open }) => {
      await open(hash);
      await opener(page).click();
      const dialog = page.locator("dialog[open]");
      await expect(dialog.getByRole("heading", { level: 2 }).first()).toHaveText(title);
      await dialog.locator(".title button").click();
      await expect(dialog).toHaveCount(0);
    });
  }
});
