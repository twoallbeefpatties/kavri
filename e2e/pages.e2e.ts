import type { Locator, Page } from "@playwright/test";
import { expect, MONDAY, test } from "./server.js";

const PAGES = ["timesheet", `timesheet/${MONDAY}`, "timeoff", "review", "reports", "dashboards", "forecast", "clients", "projects", "tasks", "team", "team/sam", "devices", "settings", "profile"];
const SIZES = {
  desktop: { viewport: { width: 1300, height: 900 }, colorScheme: "light" },
  phone: { viewport: { width: 390, height: 844 }, colorScheme: "light" },
  dark: { viewport: { width: 1300, height: 900 }, colorScheme: "dark" },
} as const;

for (const [name, size] of Object.entries(SIZES)) {
  test.describe(name, () => {
    test.use(size);
    for (const hash of PAGES) {
      test(`${hash} opens and does not scroll sideways`, async ({ page, server, open }) => {
        await open(hash.replace("/sam", `/${server.sam}`));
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

test("VS Code is connected with a link that works once, or with a token", async ({ page, open, server }) => {
  await open("devices");
  await page.getByRole("button", { name: "Add device" }).first().click();
  const dialog = page.locator("dialog");
  await dialog.getByLabel("Name").fill("work laptop");
  await dialog.getByRole("button", { name: "Continue" }).click();
  const link = new URL((await dialog.getByRole("link", { name: "Open VS Code" }).getAttribute("href"))!);
  expect(link.href).toMatch(/^vscode:\/\/kavri\.kavri-vscode\/connect\?/);
  expect(link.searchParams.get("url")).toBe(server.url);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/link.png` });
  const reply = await fetch(`${server.url}/v1/auth/device`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: link.searchParams.get("code") }),
  });
  expect(await reply.json()).toMatchObject({ name: "work laptop" });
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("row", { name: /work laptop/ })).toBeVisible();

  await page.getByRole("button", { name: "Add device" }).first().click();
  await dialog.getByLabel("Name").fill("other");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await dialog.getByRole("button", { name: "Use a token instead" }).click();
  await expect(dialog.getByLabel("Device token")).toHaveValue(/^kavri_/);
});

test("an AI agent gets its own token, which says what it may do", async ({ page, open, server }) => {
  await open("devices");
  await page.getByRole("button", { name: "Add device" }).first().click();
  const dialog = page.locator("dialog");
  await dialog.getByLabel(/^For/).selectOption("agent");
  await dialog.getByLabel("Name").fill("claude");
  await dialog.getByRole("button", { name: "Add device" }).click();
  await expect(dialog.getByLabel("Command for Claude Code")).toHaveValue(/^claude mcp add kavri --env KAVRI_URL=.* -- kavri mcp$/);
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("row", { name: /claude/ })).toContainText("AI agent, until Apr 7, 2026");
  expect(server.store.devicesOf(server.me).at(-1)?.agent).toMatchObject({ id: "claude", forPerson: false });
});

test("an owner who looks for new versions is told about one, once", async ({ page, open }) => {
  await open("timesheet");
  await expect(page.getByText("is out.")).toHaveCount(0);
  await open("settings/server");
  await expect(page.getByText("Version 0.2.0.")).toBeVisible();
  await page.getByLabel("Look for new versions").click();
  await expect(page.getByRole("link", { name: "Version 0.3.0" })).toHaveAttribute("href", /releases\/tag\/v0\.3\.0$/);
  await open("devices");
  await expect(page.getByRole("link", { name: "the page of version 0.2.0" })).toHaveAttribute("href", /releases\/tag\/v0\.2\.0$/);
  await open("timesheet");
  await expect(page.getByText("Kavri 0.3.0 is out.")).toBeVisible();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/up1.png` });
  await page.locator(".notice", { hasText: "0.3.0" }).getByRole("button", { name: "Dismiss" }).click();
  await page.reload();
  await expect(page.locator("main h1")).toBeVisible();
  await expect(page.getByText("Kavri 0.3.0 is out.")).toHaveCount(0);
});

test("the page, a phone's home screen, and the API docs all get Kavri's icon", async ({ page, open, server }) => {
  await open("timesheet");
  const links = await page.locator("head link[rel~=icon], head link[rel=apple-touch-icon], head link[rel=manifest]").evaluateAll((all) => all.map((link) => (link as HTMLLinkElement).href));
  expect(links).toHaveLength(4);
  for (const link of links) expect([link, (await page.request.get(link)).status()]).toEqual([link, 200]);
  const manifest = await (await page.request.get(`${server.url}/manifest.webmanifest`)).json();
  for (const { src, type } of manifest.icons) expect((await page.request.get(`${server.url}${src}`)).headers()["content-type"]).toBe(type);
  // The logo in the page is drawn, not a broken picture.
  expect(await page.locator('img[src="/icon.svg"]').first().evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await page.goto(`${server.url}/docs/`);
  const icon = await page.locator("head link[rel=icon]").first().evaluate((link: HTMLLinkElement) => link.href);
  expect(await (await page.request.get(icon)).text()).toBe(await (await page.request.get(`${server.url}/icon.svg`)).text());
});
