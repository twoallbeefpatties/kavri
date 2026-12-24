import { chromium, type BrowserContext, type Page } from "@playwright/test";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base } from "./server.js";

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

test("the browser extension records only the sites that were chosen", async ({ server, browser_: { context, id, settings } }) => {
  const errors: string[] = [];
  settings.on("pageerror", (error) => errors.push(error.message));
  const { device, token } = server.store.createDevice("browser", server.me);

  await settings.getByLabel("Address").fill(server.url);
  await settings.getByLabel("Device token").fill("wrong");
  await settings.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(settings.getByText("The server does not accept this token.")).toBeVisible();
  await settings.getByLabel("Device token").fill(token);
  await settings.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(settings.getByText("Connected to")).toBeVisible();
  // The page never gets the token back.
  expect(await settings.content()).not.toContain(token);

  await settings.getByLabel("Site", { exact: true }).fill("github.com/acme");
  await settings.getByRole("button", { name: "Add site" }).click();
  await expect(settings.getByRole("button", { name: "Remove github.com/acme" })).toBeVisible();
  await settings.getByLabel("Site", { exact: true }).fill("docs.example.com");
  await expect(settings.getByLabel("Record", { exact: false })).toHaveValue("site");

  // Reports what the extension saw, from its own storage.
  const seen = () => settings.evaluate(() => (globalThis as any).chrome.storage.local.get(null));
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
  expect(JSON.stringify([stored, await seen()])).not.toMatch(/secret|private|pull|docs\.example/i);

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${id}/popup.html`);
  await expect(popup.getByText("Not recording this page")).toBeVisible();
  await popup.getByRole("button", { name: "Pause" }).click();
  await expect(popup.getByText("Paused")).toBeVisible();
  await page.bringToFront();
  await page.goto("https://github.com/acme/site");
  expect((await seen()).watched.label).toBeUndefined();
  await popup.getByRole("button", { name: "Resume" }).click();
  await expect.poll(async () => (await seen()).watched.tracker.paused).toBe(false);
  expect(errors).toEqual([]);
});
