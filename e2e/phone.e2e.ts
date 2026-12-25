import { at, expect, NOW, test } from "./server.js";

test.use({ viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
const shot = process.env.SHOT_DIR;
const HOUR = 3_600_000;

test("a phone gets a simple timer: start, switch, note, and stop", async ({ page, open, server }) => {
  await open("timesheet");
  await expect(page.locator("main h1")).toHaveText("No timer running");
  await expect(page.getByRole("navigation", { name: "Pages" })).toHaveCount(0);
  if (shot) await page.screenshot({ path: `${shot}/ph-1.png`, fullPage: true });

  await page.getByRole("button", { name: "Reminder emails" }).tap();
  await expect(page.locator("main h1")).toHaveText("acme/site");
  await page.getByRole("button", { name: "Something else" }).tap();
  await page.getByLabel("What are you working on?").fill("Client call");
  await page.getByRole("button", { name: "Start timer" }).tap();
  await expect(page.locator("main h1")).toHaveText("Client call");

  await page.getByRole("button", { name: "Add note" }).tap();
  await page.getByLabel("What happened?").fill("Agreed on the date");
  await page.getByRole("button", { name: "Save note" }).tap();
  await expect(page.getByText("Noted")).toBeVisible();
  await expect(page.locator("dialog")).toHaveCount(0);
  const { notes } = await (await page.request.get(`${server.url}/v1/review?from=${NOW - HOUR}&to=${NOW + HOUR}`)).json();
  expect(notes.map(({ text }: { text: string }) => text)).toEqual(["Agreed on the date"]);
  if (shot) await page.screenshot({ path: `${shot}/ph-2.png`, fullPage: true });

  await page.getByRole("button", { name: "Stop" }).tap();
  await expect(page.locator("main h1")).toHaveText("No timer running");
});

test("time from today can be fixed there, and forgotten time added", async ({ page, open, server }) => {
  const { device } = server.store.createDevice("desk", server.me);
  const shared = { timeZone: "UTC", actor: { type: "person" as const } };
  server.store.addMarks(device.id, [
    { ...shared, id: "a", kind: "start", at: at("2026-01-07", "09:00"), context: { key: "Planning" } },
    { ...shared, id: "b", kind: "stop", at: at("2026-01-07", "10:00") },
  ], NOW - HOUR);
  await open("timesheet");
  await expect(page.locator(".phone-today")).toHaveText("Today 1h 00m");
  await page.locator(".phone-items button").tap();
  await page.getByLabel("Repo or label").fill("Interview");
  await page.getByRole("button", { name: "Save", exact: true }).tap();
  await expect(page.locator(".phone-items")).toContainText("Interview");

  await page.getByRole("button", { name: "Add time" }).tap();
  await page.getByLabel("Repo or label").fill("Phone call");
  await page.locator("dialog button.primary").tap();
  await expect(page.locator(".phone-today")).toHaveText("Today 2h 00m");
  if (shot) {
    await page.screenshot({ path: `${shot}/ph-3.png`, fullPage: true });
    await page.setViewportSize({ width: 844, height: 390 });
    await page.screenshot({ path: `${shot}/ph-4.png` });
  }
});

test("the full site is one tap away, remembered, and easy to leave", async ({ page, open }) => {
  await open("projects");
  await expect(page.locator("main h1")).toHaveText("Projects");
  await open("timesheet");
  await page.getByRole("button", { name: "Full site" }).tap();
  await expect(page.locator("main h1")).toHaveText("Timesheet");
  await page.reload();
  await expect(page.locator("main h1")).toHaveText("Timesheet");
  await page.getByRole("button", { name: "Account" }).tap();
  await page.getByRole("link", { name: "Simple timer" }).tap();
  await expect(page.locator("main h1")).toHaveText("No timer running");
});
