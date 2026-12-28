import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { deleteOldActivity } from "../src/retention.js";
import { Store } from "../src/store.js";

const MIN = 60_000;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 5, 9);
const NOW = T0 + 20 * DAY;

let store: Store;
let app: FastifyInstance;
let folder: string;
let zach: string;
let sam: string;
let tokens: Record<string, string>;
let cookies: Record<string, string>;
let made = 0;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "kavri-erase-"));
  store = new Store(join(folder, "db.sqlite"));
  app = await buildApp({ store, now: () => NOW });
  [zach, sam] = ["zach", "sam"].map((name) => store.createUser({ name, email: `${name}@x`, role: "user", passwordHash: "x" }, 1)!.id) as [string, string];
  tokens = { [zach]: store.createDevice("laptop", zach).token, [sam]: store.createDevice("laptop", sam).token };
  cookies = { [zach]: store.signIn(zach, NOW), [sam]: store.signIn(sam, NOW) };
});
afterEach(async () => {
  await app.close();
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

const device = async (who: string, url: string, payload: object) => {
  const reply = await app.inject({ method: "POST", url: `/v1${url}`, headers: { authorization: `Bearer ${tokens[who]}` }, payload });
  expect(reply.json().error).toBeUndefined();
};
const web = async (who: string, method: "GET" | "POST" | "PUT", url: string, payload?: object) => {
  const reply = await app.inject({ method, url: `/v1${url}`, headers: { cookie: `kavri_session=${cookies[who]}` }, ...(payload && { payload }) });
  return reply.json();
};
const person = { type: "person" };
/** One signal a minute, both ends included. */
const work = (who: string, from: number, to: number, key = "app", actor: object = person) =>
  device(who, "/events", {
    events: Array.from({ length: to - from + 1 }, (_, i) => ({ id: `e${made++}`, at: T0 + (from + i) * MIN, timeZone: "UTC", actor, context: { key } })),
  });
const mark = (who: string, kind: string, minute: number, more: object = {}) =>
  device(who, "/marks", { marks: [{ id: `abcdef${made++}`, kind, at: T0 + minute * MIN, timeZone: "UTC", actor: person, ...more }] });
const decide = (who: string, id: string, from: number, to: number, status = "accepted", key = "app") =>
  web(who, "PUT", `/entries/${id}`, { status, actor: person, context: { key }, start: T0 + from * MIN, end: T0 + to * MIN, timeZone: "UTC", corrected: false });
/** Everything on screen, as minutes. */
const seen = async (who: string) => {
  const { drafts, entries } = await web(who, "GET", `/review?from=${T0 - DAY}&to=${T0 + 5 * DAY}`);
  return [...drafts, ...entries]
    .map((item) => [item.status ?? item.source, (item.start - T0) / MIN, (item.end - T0) / MIN])
    .sort((a, b) => a[1] - b[1]);
};
const erase = (who: string, from: number, to: number, preview = false) =>
  web(who, "POST", "/erase", { from: T0 + from * MIN, to: T0 + to * MIN, preview });

it("takes a changed note's words along, though the change was made later", async () => {
  await work(zach, 0, 60);
  await mark(zach, "note", 25, { text: "first words" });
  await mark(zach, "note", 90, { text: "kept" });
  const { notes } = await web(zach, "GET", `/review?from=${T0}&to=${T0 + DAY}`);
  const edit = (minute: number, target: string, text: string) =>
    web(zach, "POST", "/marks", { marks: [{ id: `edit${minute}`, kind: "edit", at: T0 + minute * MIN, timeZone: "UTC", actor: person, target, text }] });
  await edit(5000, notes[0].id, "secret edit");
  await edit(30, notes[1].id, "kept edit");
  expect((await erase(zach, 0, 61)).notes).toBe(1);
  for (const path of ["db.sqlite", "db.sqlite-wal"].map((name) => join(folder, name))) {
    if (existsSync(path)) expect(readFileSync(path).includes("secret edit")).toBe(false);
  }
  const after = await web(zach, "GET", `/review?from=${T0}&to=${T0 + DAY}`);
  expect(after.notes.map(({ text }: { text: string }) => text)).toEqual(["kept edit"]);
});

describe("one entry", () => {
  it("goes for good with what was recorded in it, and time around it stays the same", async () => {
    await work(zach, 0, 60);
    await work(sam, 0, 60);
    await mark(zach, "note", 25, { text: "secret note" });
    await mark(zach, "commit", 26, { text: "secret commit", context: { key: "app" } });
    await decide(zach, "a", 0, 20);
    await decide(zach, "b", 20, 40, "deleted");
    await decide(zach, "c", 40, 60);
    const others = await seen(sam);
    expect(await web(zach, "POST", "/entries/b/erase")).toEqual({ entries: 1, drafts: 0, activity: 20, timers: 0, notes: 1, commits: 1 });
    expect(await seen(zach)).toEqual([["accepted", 0, 20], ["accepted", 40, 60]]);
    // Undoing what is beside it brings back only that.
    await web(zach, "POST", "/entries/remove", { ids: ["a", "c"] });
    expect(await seen(zach)).toEqual([["activity", 0, 19], ["activity", 40, 60]]);
    expect(await seen(sam)).toEqual(others);
    store.close();
    for (const name of ["db.sqlite", "db.sqlite-wal"]) {
      const path = join(folder, name);
      if (existsSync(path)) expect(readFileSync(path).includes("secret commit")).toBe(false);
      if (existsSync(path)) expect(readFileSync(path).includes("secret note")).toBe(false);
    }
    store = new Store(join(folder, "db.sqlite"));
  });

  it("leaves no signal behind that could count again", async () => {
    await work(zach, 0, 30, "secret");
    await mark(zach, "away", 29.8);
    await mark(zach, "back", 42);
    await work(zach, 42, 60, "other");
    await decide(zach, "s", 0, 30, "deleted", "secret");
    await web(zach, "POST", "/entries/s/erase");
    expect(await seen(zach)).toEqual([["activity", 42, 60]]);
    expect(store.eventsBetween(zach, 0, NOW).some(({ context }) => context.key === "secret")).toBe(false);
  });

  it("waits while recorded time beside it is still to accept, since that would change", async () => {
    await work(zach, 0, 60);
    await decide(zach, "b", 20, 40, "deleted");
    const before = await seen(zach);
    expect((await web(zach, "POST", "/entries/b/erase")).error.code).toBe("reaches_outside");
    expect(await seen(zach)).toEqual(before);
  });

  it("keeps an agent's time in the same hour", async () => {
    await work(zach, 0, 30);
    await work(zach, 0, 30, "app", { type: "agent", id: "bot" });
    await decide(zach, "a", 0, 30, "deleted");
    await web(zach, "POST", "/entries/a/erase");
    expect(await seen(zach)).toEqual([["activity", 0, 30]]);
    expect(store.eventsBetween(zach, 0, NOW).every(({ actor }) => actor.type === "agent")).toBe(true);
  });

  it("keeps the end of a timer that the erased one had stopped", async () => {
    await mark(zach, "start", 0, { context: { key: "first" } });
    await mark(zach, "start", 30, { context: { key: "second" } });
    await mark(zach, "stop", 60);
    await decide(zach, "b", 30, 60, "deleted", "second");
    expect((await web(zach, "POST", "/entries/b/erase")).timers).toBe(1);
    expect(await seen(zach)).toEqual([["timer", 0, 30]]);
    expect((await web(zach, "GET", "/timer")).running).toBeUndefined();
  });

  it("refuses part of a timer, someone else's entry, and a device", async () => {
    await mark(zach, "start", 0, { context: { key: "app" } });
    await mark(zach, "stop", 60);
    await decide(zach, "a", 0, 30, "deleted");
    expect((await web(zach, "POST", "/entries/a/erase")).error.code).toBe("reaches_outside");
    expect((await web(sam, "POST", "/entries/a/erase")).error.code).toBe("no_entry");
    const reply = await app.inject({ method: "POST", url: "/v1/erase", headers: { authorization: `Bearer ${tokens[zach]}` }, payload: { from: 0, to: NOW } });
    expect(reply.json().error.code).toBe("sign_in_needed");
    expect(await seen(zach)).toHaveLength(2);
  });
});

describe("a range of days", () => {
  it("counts first, then deletes, and leaves other days and people alone", async () => {
    for (const who of [zach, sam]) for (const day of [0, 1, 2]) await work(who, day * 1440, day * 1440 + 30);
    await decide(zach, "a", 1440, 1450);
    await mark(zach, "note", 1445, { text: "hi" });
    const others = await seen(sam);
    const counts = { entries: 1, drafts: 1, activity: 31, timers: 0, notes: 1, commits: 0 };
    expect(await erase(zach, 1440 - 540, 2880 - 540, true)).toEqual(counts);
    expect(await seen(zach)).toHaveLength(4);
    expect(await erase(zach, 1440 - 540, 2880 - 540)).toEqual(counts);
    expect(await seen(zach)).toEqual([["activity", 0, 30], ["activity", 2880, 2910]]);
    expect(await seen(sam)).toEqual(others);
  });

  it("refuses to cut through time or a running timer", async () => {
    await work(zach, 0, 60);
    expect((await erase(zach, 30, 90)).error.code).toBe("reaches_outside");
    await mark(zach, "start", 100, { context: { key: "app" } });
    expect((await erase(zach, 90, 200)).error.code).toBe("timer_running");
    expect((await erase(zach, 90, 90)).error.code).toBe("invalid_range");
    expect(await seen(zach)).toEqual([["activity", 0, 60]]);
  });

  it("refuses time that was submitted for review", async () => {
    const at = { from: T0, to: T0 + 60 * MIN };
    const owner = store.createUser({ name: "o", email: "o@x", role: "owner", passwordHash: "x" }, 1)!.id;
    cookies[owner] = store.signIn(owner, NOW);
    const { id } = await web(owner, "POST", "/projects", { name: "Site", needsReview: true });
    const saved = await web(zach, "PUT", "/entries/a", { status: "accepted", actor: person, context: { key: "app" }, start: at.from, end: at.to, timeZone: "UTC", corrected: false, projectId: id });
    expect(saved.error).toBeUndefined();
    expect((await web(zach, "PUT", "/reviews/2026-01-05", { start: Date.UTC(2026, 0, 5), end: Date.UTC(2026, 0, 12) })).error).toBeUndefined();
    expect((await erase(zach, -60, 120)).error.code).toBe("time_locked");
  });
});

describe("activity older than people keep", () => {
  it("goes only where nothing is left to accept, and accepted time stays", async () => {
    for (const day of [0, 1, 15]) await work(zach, day * 1440, day * 1440 + 30);
    await work(sam, 0, 30);
    await decide(zach, "a", 0, 30);
    expect(deleteOldActivity(store, NOW)).toBe(0);
    await web(zach, "PUT", "/me", { keepActivityDays: 7 });
    const before = await seen(zach);
    expect(deleteOldActivity(store, NOW)).toBe(31);
    expect(await seen(zach)).toEqual(before);
    expect(store.eventsBetween(zach, 0, NOW)).toHaveLength(62);
    expect(store.eventsBetween(sam, 0, NOW)).toHaveLength(31);
    await decide(zach, "b", 1440, 1470, "deleted");
    expect(deleteOldActivity(store, NOW)).toBe(31);
    expect(deleteOldActivity(store, NOW)).toBe(0);
  });

  it("keeps a whole stretch while any of it is still to accept", async () => {
    await work(zach, 0, 60);
    await decide(zach, "a", 0, 30);
    await web(zach, "PUT", "/me", { keepActivityDays: 7 });
    expect(deleteOldActivity(store, NOW)).toBe(0);
    await web(zach, "PUT", "/me", { keepActivityDays: null });
    expect(store.keepActivityDays(zach)).toBeNull();
    expect((await web(zach, "PUT", "/me", { keepActivityDays: 1 })).error.code).toBe("invalid_request");
  });

  it("keeps what a running timer hides, since a late stop can show it again", async () => {
    await mark(zach, "start", -10, { context: { key: "forgotten" } });
    await work(zach, 0, 60);
    await web(zach, "PUT", "/me", { keepActivityDays: 7 });
    expect(deleteOldActivity(store, NOW)).toBe(0);
    await mark(zach, "stop", -5);
    expect(await seen(zach)).toContainEqual(["activity", 0, 60]);
  });
});

it("corrects accepted time together with the upload, or not at all, so a retry repairs it", async () => {
  await work(zach, 0, 60);
  const real = store.reopen.bind(store);
  store.reopen = () => {
    throw new Error("busy");
  };
  const marks = [{ id: "s", kind: "start", at: T0 + 20 * MIN, timeZone: "UTC", actor: person, context: { key: "call" } }];
  const post = () => app.inject({ method: "POST", url: "/v1/marks", headers: { authorization: `Bearer ${tokens[zach]}` }, payload: { marks } });
  expect((await post()).statusCode).toBe(500);
  store.reopen = real;
  expect((await post()).json()).toMatchObject({ added: 1 });
});

it("tells a device about its last timer only while that is recent", async () => {
  await mark(zach, "start", 0, { context: { key: "old" } });
  await mark(zach, "stop", 60);
  const reply = await app.inject({ url: "/v1/timer", headers: { authorization: `Bearer ${tokens[zach]}` } });
  expect(reply.json()).toEqual({});
  expect((await web(zach, "GET", "/timer")).last.context.key).toBe("old");
});

it("a stop that arrives late ends only the timer it was for", async () => {
  await mark(zach, "start", 30, { context: { key: "B" } });
  await mark(zach, "stop", 120, { started: T0 + 30 * MIN });
  await mark(zach, "start", 0, { context: { key: "A" } });
  await mark(zach, "stop", 60, { started: T0 });
  expect(await seen(zach)).toEqual([["timer", 0, 30], ["timer", 30, 120]]);
  const wrong = await web(zach, "POST", "/marks", { marks: [{ id: "x", kind: "note", at: T0, timeZone: "UTC", actor: person, text: "a", started: 5 }] });
  expect(wrong.error.code).toBe("invalid_mark");
});
