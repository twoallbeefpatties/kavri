import type { Page } from "@playwright/test";
import { expect, NOW, PASSWORD, test } from "./server.js";

const HOUR = 3_600_000;
const url = (path: string) => new RegExp(`/v1/${path}`);
/** The computer slept, and the page is looked at again. */
async function wake(page: Page) {
  await page.clock.setSystemTime(NOW + 8 * HOUR);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}
const alert = (page: Page) => page.getByRole("alert");

const LOGIN = { status: 200, contentType: "text/html", body: "<h1>Log in to continue</h1>" };

test("after a long sleep, a network that comes back late goes unnoticed", async ({ page, open }) => {
  await open("timesheet");
  let tries = 0;
  await page.route(url("timer$"), (route) => (++tries <= 2 ? route.fulfill(LOGIN) : route.continue()));
  await wake(page);
  await expect
    .poll(async () => {
      expect(await alert(page).count()).toBe(0);
      await page.clock.runFor(500);
      return tries;
    })
    .toBeGreaterThan(2);
  await expect(alert(page)).toHaveCount(0);
  await expect(page.locator("main h1")).toHaveText("Timesheet");
});

test("the first page opens by itself once the server is back", async ({ page, server, context }) => {
  await context.addCookies([{ name: "kavri_session", value: server.cookie, url: server.url }]);
  await page.clock.install({ time: NOW });
  await page.route(url("auth$"), (route) => route.fulfill(LOGIN));
  await page.goto(server.url);
  await expect(page.locator("main h1")).toHaveText("Kavri is not answering");
  await page.unroute(url("auth$"));
  await page.clock.runFor(5_000);
  await expect(page.locator("main h1")).toHaveText("Timesheet");
});

test("a login page of a proxy in front does not break the page, and it recovers by itself", async ({ page, open }) => {
  await open("timesheet");
  await page.route(url(""), (route) => route.fulfill(LOGIN));
  await wake(page);
  await expect.poll(async () => (await page.clock.runFor(2_000), alert(page).count())).toBe(1);
  await expect(alert(page)).toContainText("Reload the page");
  await expect(page.locator("main h1")).toHaveText("Timesheet");
  await page.unroute(url(""));
  await expect.poll(async () => (await page.clock.runFor(10_000), alert(page).count())).toBe(0);
});

test("one refused request does not sign anyone out", async ({ page, context, server }) => {
  await context.addCookies([{ name: "kavri_session", value: server.cookie, url: server.url }]);
  await page.goto(server.url);
  await expect(page.locator("main h1")).toHaveText("Timesheet");
  let asked = 0;
  await page.route(url("timer$"), (route) =>
    ++asked === 1 ? route.fulfill({ status: 401, json: { error: { code: "unauthorized", message: "No" } } }) : route.continue(),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => asked).toBeGreaterThanOrEqual(2);
  await expect(page.locator("main h1")).toHaveText("Timesheet");
});

test("a tab that was signed out opens again once another tab signed in", async ({ page, context, server }) => {
  await page.goto(server.url);
  await expect(page.locator("main h1")).toHaveText("Sign in");
  const other = await context.newPage();
  await other.goto(server.url);
  await other.getByLabel("Email").fill("ann@example.com");
  await other.locator("#password").fill(PASSWORD);
  await other.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(other.locator("main h1")).toHaveText("Timesheet");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator("main h1")).toHaveText("Timesheet");
});

test("someone who really is signed out is asked to sign in", async ({ page, context, server }) => {
  await context.addCookies([{ name: "kavri_session", value: server.cookie, url: server.url }]);
  await page.goto(server.url);
  await expect(page.locator("main h1")).toHaveText("Timesheet");
  server.store.signOutEverywhere(server.me);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByText("You were signed out.")).toBeVisible();
});
