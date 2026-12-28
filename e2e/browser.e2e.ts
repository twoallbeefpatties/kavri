import { chromium, type BrowserContext, type Page } from "@playwright/test";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base } from "./server.js";

type Extension = { context: BrowserContext; id: string; settings: Page };

const built = fileURLToPath(new URL("../apps/browser/dist", import.meta.url));

/**
 * The extension in a real browser. Extensions need the whole of Chromium: `npx playwright install chromium`.
 * Nobody can click the browser's own question about access here, so this copy has it for the sites used.
 */
const test = base.extend<{ browser_: { context: BrowserContext; id: string; settings: Page } }>({
  browser_: async ({}, use, info) => {
    test.skip(!process.env.CI && !existsSync(chromium.executablePath()), "Needs npx playwright install chromium");
    const folder = info.outputPath("extension");
    cpSync(built, folder, { recursive: true });
    const manifest = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8"));
    const allowed = { ...manifest, host_permissions: ["https://github.com/*", "https://docs.example.com/*", "http://127.0.0.1/*"] };
    writeFileSync(join(folder, "manifest.json"), JSON.stringify(allowed));
    const context = await chromium.launchPersistentContext(info.outputPath("profile"), {
      channel: "chromium",
      args: [`--disable-extensions-except=${folder}`, `--load-extension=${folder}`],
    });
    // No page leaves this computer.
    await context.route(/^https:/, (route) => route.fulfill({ contentType: "text/html", body: "<title>Secret title</title>Secret text" }));
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const id = new URL(worker.url()).host;
    const settings = await context.newPage();
    await settings.goto(`chrome-extension://${id}/options.html`);
    await use({ context, id, settings });
    await context.close();
    rmSync(folder, { recursive: true });
  },
});

// The extension runs on the real clock, so the server has to as well.
test.use({ realTime: true });

/** Runs in the extension's page: only there can its key be used. */
async function opened(): Promise<any> {
  const saved = await (globalThis as any).chrome.storage.local.get(null);
  const wait = (request: any) => new Promise<any>((done, failed) => ((request.onsuccess = () => done(request.result)), (request.onerror = failed)));
  const key = await wait((await wait((globalThis as any).indexedDB.open("kavri"))).transaction("keys").objectStore("keys").get("token"));
  const bytes = (text: string) => Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));
  for (const [name, value] of Object.entries<any>(saved)) {
    if (typeof value?.iv === "string") saved[name] = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(value.iv) }, key, bytes(value.data))));
  }
  return saved;
}

/** The way a person does it: the address in the settings, then the server's own page. */
async function signIn({ context, settings }: Extension, server: { url: string; cookie: string }, name?: string) {
  await context.addCookies([{ name: "kavri_session", value: server.cookie, url: server.url, httpOnly: true, sameSite: "Strict" }]);
  await settings.getByLabel("Address of your server").fill(server.url);
  const [page] = await Promise.all([context.waitForEvent("page"), settings.getByRole("button", { name: "Sign in", exact: true }).click()]);
  const code = (await settings.locator("#code").textContent())!;
  await expect(page.locator(".connect-code")).toHaveText(code);
  if (name) await page.getByLabel("Name").fill(name);
  if (process.env.SHOT_DIR) await settings.screenshot({ path: `${process.env.SHOT_DIR}/extension-sign-in.png`, fullPage: true });
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(settings.locator("#server")).toHaveText(server.url);
  await page.close();
}

test("the browser extension records only the sites that were chosen", async ({ server, browser_: { context, id, settings } }) => {
  const errors: string[] = [];
  settings.on("pageerror", (error) => errors.push(error.message));
  await settings.getByLabel("Address of your server").fill("http://kavri.example.com");
  await settings.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(settings.getByText("Use an address that starts with https://")).toBeVisible();
  await signIn({ context, id, settings }, server, "work browser");
  const device = server.store.devicesOf(server.me).find(({ name }) => name === "work browser")!;
  // Neither the pages nor the browser's storage has the token as it is.
  const kept = await settings.evaluate(async () => JSON.stringify([await (globalThis as any).chrome.storage.local.get(null), await (globalThis as any).chrome.storage.session.get(null)]));
  expect(kept + (await settings.content())).not.toMatch(/kavri_[\w-]{10}/);

  await settings.getByLabel("Site", { exact: true }).fill("github.com/acme");
  await settings.getByRole("button", { name: "Add site" }).click();
  await expect(settings.getByRole("button", { name: "Remove github.com/acme" })).toBeVisible();
  await settings.getByLabel("Site", { exact: true }).fill("docs.example.com");
  await expect(settings.locator("select[name=repos]")).toHaveValue("site");

  // What the extension saw, from its own storage, as it is there and decrypted.
  const onDisk = () => settings.evaluate(() => (globalThis as any).chrome.storage.local.get(null));
  const seen = () => settings.evaluate(opened);
  const page = await context.newPage();
  await page.goto("https://docs.example.com/private");
  await page.goto("https://github.com/me/app");
  await page.goto("https://github.com/acme/site/pull/12?secret=1");
  await expect.poll(async () => (await seen()).watched?.label).toBe("github.com/acme/site");
  await page.goto("https://github.com/me/app");
  await expect.poll(async () => (await seen()).watched?.label).toBeUndefined();

  // Once a minute it uploads. This is that minute, sooner.
  await settings.evaluate(() => (globalThis as any).chrome.alarms.create("heartbeat", { delayInMinutes: 0.01, periodInMinutes: 1 }));
  await expect.poll(async () => (await seen()).events?.length).toBe(0);
  const stored = server.store.eventsBetween(server.me, 0, Number.MAX_SAFE_INTEGER).filter((event) => event.deviceId === device.id);
  expect(stored.length).toBeGreaterThan(0);
  expect(new Set(stored.map(({ context: { key } }) => key))).toEqual(new Set(["github.com/acme/site"]));
  // Which sites are recorded is private too.
  expect(JSON.stringify(await onDisk())).not.toMatch(/github|docs\.example|acme/);
  expect(JSON.stringify([stored, { ...(await seen()), sites: [] }])).not.toMatch(/secret|private|pull|docs\.example/i);

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${id}/popup.html`);
  await popup.getByRole("button", { name: "Pause" }).click();
  await popup.getByRole("button", { name: "Until I resume" }).click();
  await expect(popup.locator("#state")).toHaveText("Paused");
  await page.bringToFront();
  await page.goto("https://github.com/acme/site");
  expect((await seen()).watched.label).toBeUndefined();
  await popup.getByRole("button", { name: "Resume" }).click();
  await expect.poll(async () => (await seen()).watched.tracker.paused).toBe(false);
  expect(errors).toEqual([]);
});

test("the popup runs timers for tasks, asks about gaps, and adds notes", async ({ server, browser_ }) => {
  const { context, id } = browser_;
  const MIN = 60_000;
  const now = Date.now();
  const { device } = server.store.createDevice("laptop", server.me);
  const events = [];
  for (const [from, to] of [[70, 50], [20, 1]] as const) {
    for (let ago = from; ago >= to; ago--) events.push({ id: `e${ago}`, at: now - ago * MIN, timeZone: "UTC", actor: { type: "person" as const }, context: { key: "github.com/me/app" } });
  }
  server.store.addEvents(device.id, events, now);
  await signIn(browser_, server);

  const popup = await context.newPage();
  await popup.setViewportSize({ width: 380, height: 600 });
  const errors: string[] = [];
  popup.on("pageerror", (error) => errors.push(error.message));
  await popup.goto(`chrome-extension://${id}/popup.html`);
  // Just after midnight, today has no time around the gap.
  const early = new Date(now - 70 * MIN).getDate() !== new Date(now).getDate();
  const shot = async (name: string) => {
    if (process.env.SHOT_DIR) await popup.screenshot({ path: `${process.env.SHOT_DIR}/popup-${name}.png` });
  };
  await expect(popup.locator("#total")).toHaveText(/\dm$/);
  if (!early) {
    await expect(popup.locator("#gap")).toContainText("More me/app?");
    await shot("gap");
    const marks = () => server.store.exportOf(server.me).marks.filter(({ kind }) => kind === "start").length;
    const before = marks();
    await popup.getByRole("button", { name: "Not work" }).click();
    await expect(popup.locator("#gap")).toBeHidden();
    await popup.getByRole("button", { name: "Undo" }).click();
    await expect(popup.locator("#gap")).toBeVisible();
    await popup.getByRole("button", { name: "A call" }).click();
    await expect(popup.locator("#undo")).toContainText("Call");
    await shot("undo");
    expect(marks()).toBe(before);
    // It is sent once it can no longer be taken back.
    await expect(popup.locator("#lines")).toContainText("Call", { timeout: 20_000 });
    await expect(popup.locator("#undo")).toBeHidden();
    await expect(popup.locator("#lines")).toContainText("2 stretches");
  }

  await popup.getByRole("button", { name: "Start timer" }).first().click();
  await popup.getByLabel("Working on").fill("Client call");
  await popup.getByLabel("Task").selectOption({ label: await popup.locator("#task option", { hasText: "Reminder emails" }).first().innerText() });
  await shot("form");
  await popup.locator("#timer").getByRole("button", { name: "Start timer" }).click();
  await expect(popup.locator("#running-name")).toContainText("Reminder emails");
  await shot("timer");
  await popup.reload();
  await expect(popup.locator("#clock")).toHaveText(/^00:0\d:\d\d$/);
  await popup.getByRole("button", { name: "Stop timer" }).click();
  await expect(popup.locator("#now")).toBeVisible();

  await popup.getByLabel("Add a note to your day").fill("Paired on rounding");
  await popup.getByRole("button", { name: "Add", exact: true }).click();
  await expect(popup.getByText("Note added")).toBeVisible();
  await shot("quiet");
  expect(errors).toEqual([]);
});

test("the popup keeps what was typed when saving fails, and never offers to record Kavri", async ({ server, browser_ }) => {
  const { context, id } = browser_;
  await signIn(browser_, server);
  /** The popup opens in a tab here, so it is told which page it was opened on. */
  const popupOn = async (url: string) => {
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 380, height: 600 });
    await popup.addInitScript((url) => {
      const { chrome } = globalThis as any;
      chrome.tabs.query = async () => [{ url, title: "" }];
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = async (message: any) => (message.type === "note" ? { ...(await send({ type: "view" })), error: "Something went wrong. Try again." } : send(message));
    }, url);
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await expect(popup.locator("#now")).toBeVisible();
    return popup;
  };
  const other = await popupOn("https://docs.example.com/private");
  await expect(other.locator("#site")).toHaveText("docs.example.com");
  await expect(other.getByRole("button", { name: "Record…" })).toBeVisible();
  if (process.env.SHOT_DIR) await other.screenshot({ path: `${process.env.SHOT_DIR}/popup-offer.png` });
  await other.getByLabel("Add a note to your day").fill("Long thought");
  await other.getByRole("button", { name: "Add", exact: true }).click();
  await expect(other.getByText("Something went wrong")).toBeVisible();
  await expect(other.getByLabel("Add a note to your day")).toHaveValue("Long thought");

  const own = await popupOn(`${server.url}/#timesheet`);
  await expect(own.getByText("This is your Kavri server.")).toBeVisible();
  await expect(own.getByRole("button", { name: "Record…" })).toBeHidden();
  await expect(own.getByRole("button", { name: "Start timer" }).first()).toBeVisible();
});
