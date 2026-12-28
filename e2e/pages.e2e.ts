import type { Locator, Page } from "@playwright/test";
import { expect, MONDAY, NOW, PASSWORD, test } from "./server.js";

const PAGES = ["timesheet", `timesheet/${MONDAY}`, "review", "reports", "dashboards", "forecast", "clients", "projects", "tasks", "team", "team/sam", "audit", "devices", "settings", "profile"];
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
    ["Hours of Ann Example", "forecast", (page) => button(page, "Edit hours of Ann Example")],
    ["Add client", "clients", (page) => button(page, "Add client")],
    ["Add project", "projects", (page) => button(page, "Add project")],
    ["Add task", "tasks", (page) => button(page, "Add task")],
    ["Add work type", "tasks", (page) => button(page, "Add work type")],
    ["Add person", "team", (page) => button(page, "Add person")],
    ["Add device", "devices", (page) => button(page, "Add device")],
    ["Rename device", "devices", (page) => button(page, "Rename")],
    ["Remove laptop?", "devices", (page) => button(page, "Remove")],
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

/** What an app does when someone signs in there. */
async function askFor(url: string, path: string, body: object) {
  const reply = await fetch(`${url}/v1/auth/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return reply.json() as Promise<Record<string, string>>;
}

test("a device is connected by signing in, and only once its person allows it", async ({ page, open, server }) => {
  const { secret, code } = await askFor(server.url, "requests", { name: "laptop, VS Code" });
  await open(`connect=${code}`);
  await expect(page.locator(".connect-code")).toHaveText(code!);
  await expect(page.getByText("Ann Example")).toBeVisible();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/connect.png` });
  expect(await askFor(server.url, "requests/token", { secret })).toEqual({ status: "waiting" });
  await page.getByLabel("Name").fill("work laptop");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Connected" })).toBeVisible();
  expect(await askFor(server.url, "requests/token", { secret })).toMatchObject({ status: "allowed", name: "work laptop" });
  await page.getByRole("button", { name: "Open Kavri" }).click();
  await open("devices");
  await expect(page.getByRole("row", { name: /work laptop/ })).toBeVisible();

  // Written the way VS Code opens it.
  const other = await askFor(server.url, "requests", { name: "stranger" });
  await open(`connect%3D${other.code}`);
  await page.getByRole("button", { name: "Refuse" }).click();
  await expect(page.getByRole("heading", { name: "Refused" })).toBeVisible();
  expect(await askFor(server.url, "requests/token", { secret: other.secret })).toEqual({ status: "refused" });
});

test("someone signed out signs in first, then connects the device", async ({ page, open, server }) => {
  const { code } = await askFor(server.url, "requests", { name: "laptop" });
  await open(`connect=${code}`);
  await page.getByRole("button", { name: "Not you?" }).click();
  await expect(page.getByText("Sign in to connect your device.")).toBeVisible();
  await page.getByLabel("Email").fill("ann@example.com");
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.locator(".connect-code")).toHaveText(code!);
});

test("Devices shows how to connect each app, and makes tokens only for scripts and agents", async ({ page, open, server }) => {
  await open("devices");
  await page.getByRole("button", { name: "Add device" }).first().click();
  const dialog = page.locator("dialog");
  const link = new URL((await dialog.getByRole("link", { name: "Open VS Code" }).getAttribute("href"))!);
  expect(link.href).toMatch(/^vscode:\/\/kavri\.kavri-vscode\/connect\?/);
  expect([...link.searchParams]).toEqual([["url", server.url]]);
  await dialog.getByLabel("For").selectOption("cli");
  await expect(dialog.getByLabel("Command", { exact: true })).toHaveValue(`kavri connect ${server.url}`);
  await dialog.getByLabel("For").selectOption("script");
  await dialog.getByLabel("Name").fill("report");
  await dialog.getByRole("button", { name: "Add device" }).click();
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

test("the timer sits above the pages, its form opens over them, and Settings stays under Manage", async ({ page, open }) => {
  await open("timesheet");
  const pages = page.getByRole("navigation", { name: "Pages" });
  const timer = page.getByRole("button", { name: "Timer", exact: true });
  expect((await timer.boundingBox())!.y).toBeLessThan((await pages.boundingBox())!.y);
  await timer.click();
  // A click only lands when nothing covers the button.
  await page.getByLabel("What are you working on?").fill("sidebar");
  await page.getByRole("button", { name: "Start timer" }).click({ trial: true });
  await page.keyboard.press("Escape");

  await open("settings/sidebar");
  for (const name of ["Clients", "Projects", "Tasks", "Team", "Audit log", "Devices"]) await page.getByRole("button", { name: `Hide ${name}` }).click();
  await expect(pages.locator(".page-group").last()).toHaveText(/Manage\s*Settings/);
});

test("the search in the sidebar opens the quick switcher", async ({ page, open }) => {
  await open("timesheet");
  await page.getByRole("button", { name: "Search" }).click();
  await page.getByRole("combobox", { name: "Go to a page" }).fill("reports");
  await page.getByRole("option", { name: "Reports" }).first().click();
  await expect(page.locator("main h1")).toHaveText("Reports");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
});

test("Ctrl+K opens pages, starts and stops a timer, and leaves an open form alone", async ({ page, open }) => {
  await open("timesheet");
  const box = page.getByRole("combobox", { name: "Go to a page" });
  await page.keyboard.press("Control+k");
  await box.fill("forec");
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/switcher.png` });
  await page.keyboard.press("Enter");
  await expect(page.locator("main h1")).toHaveText("Forecast");
  await expect(box).toHaveCount(0);

  await page.keyboard.press("Control+k");
  await box.fill("start reminder");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Stop timer" })).toBeVisible();
  await page.keyboard.press("Control+k");
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/switcher-all.png` });
  await page.getByRole("option", { name: "Stop timer" }).click();
  await expect(page.getByRole("button", { name: "Stop timer" })).toHaveCount(0);

  await page.keyboard.press("Control+k");
  await box.fill("add time");
  await page.keyboard.press("Enter");
  await expect(page.locator("dialog[open]").getByRole("heading", { name: "Add time" })).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(box).toHaveCount(0);
});

test("a reminder shows once, and only after it was turned on", async ({ page, open, server }) => {
  await page.addInitScript(() => {
    const shown: string[] = ((window as any).shown = []);
    (window as any).Notification = class {
      static permission = "granted";
      static requestPermission = async () => "granted";
      constructor(title: string) {
        shown.push(title);
      }
    };
  });
  const shown = () => page.evaluate(() => (window as any).shown as string[]);
  const { device } = server.store.createDevice("desk", server.me);
  const start = NOW - 6 * 3_600_000;
  server.store.addMarks(device.id, [{ id: "long", kind: "start", at: start, timeZone: "UTC", actor: { type: "person" }, context: { key: "app" } }], start);
  await open("settings/reminders");
  expect(await shown()).toEqual([]);
  await page.getByLabel("Remind me in this browser").check();
  // Running the clock this far can also end a request that is on its way. The next look asks again.
  await expect
    .poll(async () => {
      await page.clock.runFor(5 * 60_000);
      return shown();
    })
    .toEqual(["Reminders are on", "Your timer is still running"]);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/reminders.png` });
  await page.clock.runFor(5 * 60_000);
  expect(await shown()).toHaveLength(2);
  await page.reload();
  await expect(page.getByLabel("Remind me in this browser")).toBeChecked();
  expect(await shown()).toEqual([]);
});

test("the sidebar fits a short window, also with a long timer for a task", async ({ page, open, server }) => {
  const { device } = server.store.createDevice("desk", server.me);
  const start = NOW - 6 * 3_600_000;
  const [task] = server.store.work.catalog(server.me).tasks;
  server.store.addMarks(device.id, [{ id: "long", kind: "start", at: start, timeZone: "UTC", actor: { type: "person" }, context: { key: "github.com/acme/site" }, taskId: task!.id }], start);
  await page.setViewportSize({ width: 1300, height: 700 });
  await open("timesheet");
  await expect(page.getByText("Long: check this").first()).toBeVisible();
  const hidden = () => page.locator(".pages").evaluate((pages) => pages.scrollHeight - pages.clientHeight);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/sh1.png` });
  expect(await hidden()).toBe(0);
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/sh2.png` });
  expect(await hidden()).toBe(0);
});

test("settings show one section at a time", async ({ page, open }) => {
  await open("settings");
  const cards = page.locator("main .card");
  await expect(cards.getByRole("heading", { level: 2 })).toHaveText(["Appearance"]);
  await page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: "Keyboard" }).click();
  await expect(cards.getByRole("heading", { level: 2 })).toHaveText(["Keyboard"]);
  await expect(page.getByRole("link", { name: "Keyboard" })).toHaveAttribute("aria-current", "page");
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/sh3.png` });
  await page.goBack();
  await expect(cards.getByRole("heading", { level: 2 })).toHaveText(["Appearance"]);
});

test("someone's hours in a week change what they have free", async ({ page, open }) => {
  await open("forecast");
  await page.getByRole("button", { name: "Edit hours of Ann Example" }).click();
  await page.getByLabel("Hours in a week").fill("30");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  const row = page.getByRole("row").filter({ has: page.getByRole("button", { name: "Edit hours of Ann Example" }) });
  await expect(row).toContainText("30h a week");
  // 20 of them are planned.
  await expect(row).toContainText("10h free");
});

test("help opens under the pointer and with the keyboard, and Escape closes only the help", async ({ page, open }) => {
  await open("clients");
  const help = page.getByRole("button", { name: "About clients" });
  const words = page.getByText("Time is for the last 30 days.");
  await expect(words).toBeHidden();
  await expect(help).toHaveAccessibleDescription(/Time is for the last 30 days/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveAccessibleName("Clients");
  await help.hover();
  await expect(words).toBeVisible();
  // The pointer can go to the words, such as to copy them.
  await words.hover();
  await page.waitForTimeout(300);
  await expect(words).toBeVisible();
  await page.mouse.move(900, 700);
  await expect(words).toBeHidden();

  await open("projects");
  await page.getByRole("button", { name: "Add project", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Time needs review").focus();
  await page.keyboard.press("Tab");
  const review = page.getByText("Left off, recorded time counts by itself.");
  await expect(review).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(review).toBeHidden();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test.describe("on a touch screen", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("help opens and closes with a tap, and stays on the screen", async ({ page, open }) => {
    await open("settings/data");
    const help = page.getByRole("button", { name: "About recorded activity" });
    const words = page.getByRole("tooltip").filter({ hasText: "minute-by-minute" });
    await help.tap();
    await expect(words).toBeVisible();
    const box = (await words.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await help.tap();
    await expect(words).toBeHidden();
    await help.tap();
    await page.getByRole("heading", { level: 1 }).tap();
    await expect(words).toBeHidden();
  });
});

test("shows the days behind a week's total, and what each day was for", async ({ page, open }) => {
  await open("dashboards");
  // Monday's time on the strict project still has to be accepted, so only Reports has it.
  await expect(page.getByRole("img", { name: /Mon 5: 2h 30m; Tue 6: 6h 00m; Wed 7: 0m/ })).toBeVisible();
  await open("reports");
  await expect(page.getByRole("img", { name: /Mon 5: 4h 00m, 1h 30m of it to accept; Tue 6: 6h 00m;/ })).toBeVisible();
  await page.getByLabel("Period").selectOption("Month");
  await expect(page.locator(".day-bars.many > span")).toHaveCount(31);
  await page.getByLabel("Period").selectOption("Year");
  await expect(page.getByRole("img", { name: "2 days with time. The most is 6h 00m on Tue, Jan 6." })).toBeVisible();
  // One square for each day, and a name for each month.
  await expect(page.locator(".day-map > span:not(.month)")).toHaveCount(365);
  await expect(page.locator(".day-map .month")).toHaveCount(12);

  await open(`timesheet/${MONDAY}`);
  const monday = page.locator(".strip .days button").first();
  await expect(monday.locator(".dot")).toHaveCount(2);
  const [first, second] = await monday.locator(".dot").evaluateAll((dots) => dots.map((dot) => dot.getBoundingClientRect().top));
  expect(first).toBe(second);
});

test("a name says more when the pointer rests on it, and Escape puts that away", async ({ page, open }) => {
  await open("projects");
  const card = page.getByRole("tooltip").filter({ hasText: "1 open task" });
  await page.getByRole("link", { name: "Strict project" }).hover();
  await page.clock.runFor(200);
  await expect(card).toHaveCount(0);
  await page.clock.runFor(300);
  await expect(card).toContainText("Acme · acme/site");
  await expect(card).toContainText("Reminder emails In progress");
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await page.getByRole("link", { name: "Strict project" }).click();
  await expect(page.locator("main h1")).toHaveText("Strict project");
  await expect(page.locator(".hover-card")).toHaveCount(0);
});

test("words on time in the calendar can be read in every color", async ({ page, open }) => {
  await open("timesheet");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const low = await page.locator(".column").first().evaluate((column) => {
      const pixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      const light = (color: string) => {
        pixel.fillStyle = color;
        pixel.fillRect(0, 0, 1, 1);
        const [red, green, blue] = [...pixel.getImageData(0, 0, 1, 1).data].map((value) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
      };
      const ratios = [];
      for (let tone = 0; tone < 6; tone++)
        for (const state of ["accepted", "draft", "live"]) {
          const block = document.createElement("button");
          block.className = `block tone-${tone} ${state}`;
          block.style.transition = "none";
          column.append(block);
          const { color, backgroundColor } = getComputedStyle(block);
          const [dark, bright] = [light(color), light(backgroundColor)].sort((a, b) => a - b);
          ratios.push((bright! + 0.05) / (dark! + 0.05));
          block.remove();
        }
      return Math.min(...ratios);
    });
    expect(low).toBeGreaterThanOrEqual(4.5);
  }
});
