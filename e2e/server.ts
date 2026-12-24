import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { test as base, expect } from "@playwright/test";
import type { Actor } from "@kavri/core";
import { buildApp } from "../apps/server/dist/app.js";
import { Store } from "../apps/server/dist/store.js";

const MIN = 60_000;
const DAY = 86_400_000;
/** A Wednesday afternoon, so the week has days before it and after it. */
export const NOW = Date.UTC(2026, 0, 7, 15);
export const MONDAY = "2026-01-05";
export const TUESDAY = "2026-01-06";

const webRoot = fileURLToPath(new URL("../apps/web/dist", import.meta.url));
const person: Actor = { type: "person" };
const at = (day: string, time: string) => Date.parse(`${day}T${time}:00Z`);

/**
 * A server of its own for each test, on any free port and in memory, so it can never reach a real copy.
 * Monday is a normal day. Tuesday has six hours without a break.
 */
async function start() {
  const store = new Store(":memory:");
  const app = await buildApp({ store, webRoot, now: () => NOW });
  const made = NOW - 30 * DAY;
  const me = store.createUser({ name: "Ann Example", email: "ann@example.com", role: "owner", passwordHash: "x" }, made)!;
  const sam = store.createUser({ name: "Sam Example", email: "sam@example.com", role: "user", passwordHash: "x" }, made)!;
  const { device } = store.createDevice("laptop", me.id);

  const client = store.work.addClient({ name: "Acme", contact: "contact@example.com" }, made);
  const open = store.work.addProject({ name: "Open project", repos: ["github.com/me/app"] }, made);
  const strict = store.work.addProject({ name: "Strict project", clientId: client, repos: ["github.com/acme/site"], needsReview: true }, made);
  store.work.addWorkType("Design", made);
  store.work.addTask({ name: "Reminder emails", projectId: strict, personId: me.id, column: "doing" }, made);
  store.work.addTask({ name: "Release image", projectId: open, personId: sam.id, column: "done" }, made);
  store.work.setPlan({ personId: me.id, projectId: open, week: MONDAY, hours: 20 });
  store.work.askTimeOff({ id: me.id, reviewer: true }, { kind: "Vacation", firstDay: "2026-01-19", lastDay: "2026-01-20" }, made);

  const record = (key: string, day: string, from: string, to: string, actor = person) => {
    const events = [];
    for (let time = at(day, from); time <= at(day, to); time += 2 * MIN) {
      events.push({ id: `${key}-${time}-${actor.type}`, at: time, timeZone: "UTC", actor, context: { key, branch: "main" } });
    }
    store.addEvents(device.id, events, at(day, to));
  };
  record("github.com/me/app", MONDAY, "09:00", "10:30");
  record("github.com/acme/site", MONDAY, "11:20", "12:50");
  record("github.com/me/app", MONDAY, "14:00", "15:00");
  record("github.com/me/app", MONDAY, "09:00", "09:40", { type: "agent", id: "claude" });
  record("github.com/me/app", TUESDAY, "08:00", "14:00");
  const shared = { timeZone: "UTC", actor: person };
  store.addMarks(
    device.id,
    [
      { ...shared, id: "note-1", kind: "note", at: at(MONDAY, "10:00"), text: "Paired on the sync bug" },
      { ...shared, id: "abc1234", kind: "commit", at: at(MONDAY, "09:50"), context: { key: "github.com/me/app" }, text: "Fix rounding" },
    ],
    at(MONDAY, "10:00"),
  );

  await app.listen({ host: "127.0.0.1", port: 0 });
  return { app, store, url: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`, cookie: store.signIn(me.id, NOW) };
}

/** Opens a page of the app, signed in, at a fixed moment. A test fails if the page throws or logs an error. */
export const test = base.extend<{ open: (hash: string) => Promise<void> }>({
  open: async ({ page, context }, use) => {
    const { app, store, url, cookie } = await start();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
    await context.addCookies([{ name: "kavri_session", value: cookie, url }]);
    await page.clock.install({ time: NOW });
    await use(async (hash) => {
      await page.goto(`${url}/#${hash}`);
      await expect(page.locator("main h1")).toBeVisible();
      await expect(page.getByText("Loading…")).toHaveCount(0);
    });
    await page.close();
    // Chromium opens connections it may never use, and closing would wait for them.
    const closed = app.close();
    app.server.closeAllConnections();
    await closed;
    store.close();
    expect(errors).toEqual([]);
  },
});
export { expect };
