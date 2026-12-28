import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { test as base, expect } from "@playwright/test";
import type { Actor } from "@kavri/core";
import { hashPassword } from "../apps/server/dist/access.js";
import { buildApp } from "../apps/server/dist/app.js";
import { Store } from "../apps/server/dist/store.js";

const MIN = 60_000;
const DAY = 86_400_000;
/** A Wednesday afternoon, so the week has days before it and after it. */
export const NOW = Date.UTC(2026, 0, 7, 15);
export const MONDAY = "2026-01-05";
export const TUESDAY = "2026-01-06";

export const PASSWORD = "correct horse battery";
const passwordHash = await hashPassword(PASSWORD);
const webRoot = fileURLToPath(new URL("../apps/web/dist", import.meta.url));
const person: Actor = { type: "person" };
export const at = (day: string, time: string) => Date.parse(`${day}T${time}:00Z`);

/** What any calendar address answers with: one meeting on Monday, in time that nothing covers. */
const CALENDAR = [
  "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//test//EN", "BEGIN:VEVENT", "UID:one", "DTSTAMP:20260101T000000Z",
  "DTSTART:20260105T130000Z", "DTEND:20260105T133000Z", "SUMMARY:Planning", "END:VEVENT", "END:VCALENDAR", "",
].join("\r\n");

/** What GitHub answers: one pull request merged on Monday, and one issue. */
const askGitHub = async (path: string) => {
  const merged = { html_url: "https://github.com/me/app/pull/12", title: "Round totals once", pull_request: { merged_at: "2026-01-05T10:05:00Z" } };
  if (path === "/user") return { code: 200, body: { login: "ann" } };
  if (path.startsWith("/search/")) return { code: 200, body: { items: path.includes("2026-01-05T00") ? [merged] : [] } };
  return path === "/repos/me/app/issues/7" ? { code: 200, body: { title: "Totals are off by a cent" } } : { code: 404, body: {} };
};

const askLatest = async () => ({ code: 200, body: { tag_name: "v0.3.0", assets: [{ name: "kavri-vscode-0.3.0.vsix" }] } });

/**
 * A server of its own for each test, on any free port and in memory, so it can never reach a real copy.
 * Monday is a normal day. Tuesday has six hours without a break.
 */
async function start(clock: () => number) {
  const store = new Store(":memory:");
  const app = await buildApp({ store, webRoot, now: clock, readCalendar: async () => CALENDAR, askGitHub, version: "0.2.0", askLatest });
  const made = NOW - 30 * DAY;
  const me = store.createUser({ name: "Ann Example", email: "ann@example.com", role: "owner", passwordHash }, made)!;
  const sam = store.createUser({ name: "Sam Example", email: "sam@example.com", role: "user", passwordHash: "x" }, made)!;
  const { device } = store.createDevice("laptop", me.id, null, made);

  const client = store.work.addClient({ name: "Acme", contact: "contact@example.com" }, made);
  const open = store.work.addProject({ name: "Open project", repos: ["github.com/me/app"] }, made);
  const strict = store.work.addProject({ name: "Strict project", clientId: client, repos: ["github.com/acme/site"], needsReview: true }, made);
  store.work.addWorkType({ name: "Design" }, made);
  store.work.addTask(me.id, { name: "Reminder emails", projectId: strict, personId: me.id, column: "doing" }, made);
  store.work.addTask(me.id, { name: "Release image", projectId: open, personId: sam.id, column: "done" }, made);
  store.work.setPlan({ personId: me.id, projectId: open, week: MONDAY, hours: 20 });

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
  return { app, store, device: device.id, me: me.id, sam: sam.id, open, strict, url: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`, cookie: store.signIn(me.id, clock()) };
}

type Server = Awaited<ReturnType<typeof start>>;

/**
 * `open` opens a page of the app, signed in, at a fixed moment. A test fails if the page throws or logs an error.
 * `server` is there to change what is on it first.
 */
export const test = base.extend<{ realTime: boolean; server: Server; open: (hash: string) => Promise<void> }>({
  realTime: [false, { option: true }],
  server: async ({ realTime }, use) => {
    const server = await start(realTime ? () => Date.now() : () => NOW);
    await use(server);
    // Chromium opens connections it may never use, and closing would wait for them.
    const closed = server.app.close();
    server.app.server.closeAllConnections();
    await closed;
    server.store.close();
  },
  open: async ({ page, context, server: { url, cookie } }, use) => {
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
    expect(errors).toEqual([]);
  },
});
export { expect };
