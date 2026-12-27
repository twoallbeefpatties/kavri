import { readFile } from "node:fs/promises";
import { expect, NOW, test } from "./server.js";

const shot = (name: string) => `${process.env.SHOT_DIR}/${name}.png`;

test("the audit log says who changed what, can be searched, and is exported as it is filtered", async ({ page, open, server }) => {
  await open("projects");
  await page.getByRole("link", { name: "Open project" }).first().click();
  await page.getByRole("button", { name: "Edit project" }).click();
  await page.getByLabel(/^Hourly rate/).fill("80");
  await page.locator("dialog[open]").getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("$80.00 an hour")).toBeVisible();
  server.store.audit.add({ area: "account", action: "sign_in_failed", person: { id: server.sam, name: "Sam Example" }, detail: "wrong password" }, NOW);
  server.store.audit.add({ by: server.sam, area: "devices", action: "device_added", person: { id: server.sam, name: "Sam Example" }, detail: "tablet" }, NOW - 86_400_000);

  // People are told what others see there.
  await open("profile");
  await expect(page.getByText("The audit log shows owners and admins when you sign in")).toBeVisible();
  if (process.env.SHOT_DIR) await page.screenshot({ path: shot("audit-profile"), fullPage: true });

  await open("audit");
  const lines = page.locator(".audit li");
  await expect(lines).toHaveCount(3);
  await expect(lines.filter({ hasText: "changed the project Open project" })).toContainText("rate: 80.00");
  if (process.env.SHOT_DIR) await page.screenshot({ path: shot("audit"), fullPage: true });
  await page.getByLabel("Find").fill("tablet");
  await expect(lines).toHaveCount(1);
  await page.getByRole("button", { name: "Clear" }).click();
  await expect(lines).toHaveCount(3);
  await page.getByLabel("Person").selectOption("Sam Example");
  await expect(lines).toHaveCount(2);

  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export for spreadsheet" }).click()]);
  expect(file.suggestedFilename()).toBe("kavri-audit-2026-01-07.csv");
  const text = await readFile(await file.path(), "utf8");
  expect(text.split("\r\n")).toHaveLength(3);
  expect(text).toContain("Not signed in,account,sign in failed,Sam Example,wrong password");

  await open(`team/${server.sam}`);
  await page.getByRole("link", { name: /in the audit log$/ }).click();
  await expect(lines).toHaveCount(2);
});

test("a long audit log goes back page by page", async ({ page, open, server }) => {
  for (let i = 0; i < 150; i++) server.store.audit.add({ by: server.me, area: "work", action: "client_added", about: `Client ${i}` }, NOW);
  await open("audit");
  await expect(page.locator(".audit li")).toHaveCount(100);
  await page.getByRole("button", { name: "Older" }).click();
  await expect(page.locator(".audit li")).toHaveCount(50);
  await expect(page.getByRole("button", { name: "Older" })).toBeDisabled();
  await page.getByRole("button", { name: "Newer" }).click();
  await expect(page.locator(".audit li")).toHaveCount(100);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  test("the audit log fits the screen, and is not there for a user", async ({ page, open, server }) => {
    server.store.audit.add({ by: server.me, area: "work", action: "project_changed", about: "Open project", changes: [{ field: "repos", from: "github.com/me/app", to: "github.com/me/app, github.com/me/a-much-longer-name-than-that" }] }, NOW);
    await open("audit");
    await expect(page.locator(".audit li")).toHaveCount(1);
    if (process.env.SHOT_DIR) await page.screenshot({ path: shot("audit-phone"), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    server.store.changeUser(server.sam, { role: "owner" }, NOW);
    server.store.changeUser(server.me, { role: "user" }, NOW);
    await page.reload();
    await expect(page.locator(".audit")).toHaveCount(0);
  });
});
