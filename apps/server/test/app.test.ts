import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { migrations, Store } from "../src/store.js";

const MIN = 60_000;
const T0 = Date.UTC(2026, 0, 5, 15);

let store: Store;
let app: FastifyInstance;
let token: string;
let deviceId: string;
let person: string;
let web: { cookie: string };

beforeEach(async () => {
  store = new Store(":memory:");
  app = await buildApp({ store, now: () => T0 + 300 * MIN });
  person = store.createUser({ name: "Zach", email: "zach@example.com", role: "owner", passwordHash: "x" }, T0)!.id;
  web = { cookie: `kavri_session=${store.signIn(person, T0 + 300 * MIN)}` };
  // A project that needs review, so recorded time waits to be accepted.
  store.work.addProject({ name: "App", repos: ["github.com/owner/repo", "Client call", "Other"], needsReview: true }, T0);
  const created = store.createDevice("laptop", person);
  token = created.token;
  deviceId = created.device.id;
});

afterEach(async () => {
  await app.close();
  store.close();
});

const event = (id: string, minute: number, extra: object = {}) => ({
  id,
  at: T0 + minute * MIN,
  timeZone: "America/Chicago",
  actor: { type: "person" },
  context: { key: "github.com/owner/repo", branch: "main" },
  ...extra,
});

const send = (events: unknown[], auth = token) =>
  app.inject({ method: "POST", url: "/v1/events", headers: { authorization: `Bearer ${auth}` }, payload: { events } });

const read = (fromMinute = -60, toMinute = 600, auth = token) =>
  app.inject({
    url: `/v1/sessions?from=${T0 + fromMinute * MIN}&to=${T0 + toMinute * MIN}`,
    headers: { authorization: `Bearer ${auth}` },
  });

const accepted = (startMinute: number, endMinute: number, extra: object = {}) => ({
  status: "accepted",
  actor: { type: "person" },
  context: { key: "github.com/owner/repo", branch: "main" },
  start: T0 + startMinute * MIN,
  end: T0 + endMinute * MIN,
  timeZone: "America/Chicago",
  corrected: false,
  ...extra,
});

const put = (id: string, payload: object) =>
  app.inject({ method: "PUT", url: `/v1/entries/${id}`, headers: web, payload });

/** The day as minutes: drafts, then entries. */
const review = async (fromMinute = -60, toMinute = 600) => {
  const response = await app.inject({
    url: `/v1/review?from=${T0 + fromMinute * MIN}&to=${T0 + toMinute * MIN}`,
    headers: web,
  });
  const minutes = (items: { start: number; end: number }[]) =>
    items.map((item) => [(item.start - T0) / MIN, (item.end - T0) / MIN]);
  const body = response.json();
  return { drafts: minutes(body.drafts), entries: minutes(body.entries), body };
};

describe("access", () => {
  it("needs a valid token on every v1 endpoint", async () => {
    for (const authorization of [undefined, "Bearer wrong", `Basic ${token}`, "Bearer "]) {
      const headers = authorization ? { authorization } : {};
      const get = await app.inject({ url: `/v1/sessions?from=0&to=1`, headers });
      const post = await app.inject({ method: "POST", url: "/v1/events", headers, payload: { events: [event("a", 0)] } });
      const review = await app.inject({ url: `/v1/review?from=0&to=1`, headers });
      const put = await app.inject({ method: "PUT", url: "/v1/entries/x", headers, payload: accepted(0, 10) });
      const remove = await app.inject({ method: "DELETE", url: "/v1/entries/x", headers });
      expect([get, post, review, put, remove].map((r) => r.statusCode)).toEqual([401, 401, 401, 401, 401]);
    }
    expect(store.eventsBetween(person, 0, T0 * 2)).toEqual([]);
  });

  it("stops a revoked device at once", async () => {
    expect((await read()).statusCode).toBe(200);
    expect(store.revokeDevice(deviceId)).toBe(true);
    expect((await read()).statusCode).toBe(401);
  });
});

describe("activity", () => {
  it("turns saved events into sessions", async () => {
    const saved = await send([event("a", 0), event("b", 10), event("c", 50), event("d", 60)]);
    expect(saved.json()).toEqual({ added: 4, duplicates: 0 });

    const body = (await read()).json();
    expect(body.sessions.map((s: { durationMs: number }) => s.durationMs / MIN)).toEqual([10, 10]);
    expect(body.sessions[0]).toMatchObject({
      context: { key: "github.com/owner/repo", branch: "main" },
      deviceIds: [deviceId],
      days: [{ date: "2026-01-05", start: T0, end: T0 + 10 * MIN }],
    });
    expect(body.gaps).toHaveLength(1);
  });

  it("counts a retried upload once", async () => {
    await send([event("a", 0), event("b", 5)]);
    expect((await send([event("a", 0), event("b", 5), event("c", 6)])).json()).toEqual({ added: 1, duplicates: 2 });
  });

  it("keeps the same event ID from two devices", async () => {
    const other = store.createDevice("desktop", person).token;
    await send([event("a", 0)]);
    expect((await send([event("a", 5)], other)).json().added).toBe(1);
    expect((await read()).json().sessions[0]).toMatchObject({ eventCount: 2, durationMs: 5 * MIN });
  });

  it("returns a session that crosses the edge of the range whole", async () => {
    await send([event("a", 0), event("b", 10), event("c", 20)]);
    expect((await read(5, 8)).json().sessions[0].durationMs).toBe(20 * MIN);
    expect((await read(30, 40)).json().sessions).toEqual([]);
  });

  it("keeps agents apart", async () => {
    await send([event("a", 0), event("b", 10), event("c", 1, { actor: { type: "agent", id: "builder" } })]);
    const actors = (await read()).json().sessions.map((s: { actor: unknown }) => s.actor);
    expect(actors).toEqual([{ type: "person" }, { type: "agent", id: "builder" }]);
  });

  it("reports events from the future", async () => {
    await send([event("a", 0), event("late", 400)]);
    const body = (await read()).json();
    expect(body.sessions).toHaveLength(1);
    expect(body.rejected).toMatchObject([{ deviceId, reason: "clock-ahead" }]);
  });
});

describe("review", () => {
  beforeEach(() => send([event("a", 0), event("b", 10), event("c", 50), event("d", 60)]));

  it("moves accepted time out of the drafts, and a retry changes nothing", async () => {
    expect(await review()).toMatchObject({ drafts: [[0, 10], [50, 60]], entries: [] });
    for (let i = 0; i < 2; i++) {
      const response = await put("one", accepted(0, 10));
      expect([response.statusCode, response.json()]).toEqual([200, { id: "one", ...accepted(0, 10) }]);
    }
    expect(await review()).toMatchObject({ drafts: [[50, 60]], entries: [[0, 10]] });
  });

  it("keeps a decision when earlier activity arrives late", async () => {
    await put("one", accepted(0, 10));
    await send([event("late", -5)]);
    expect(await review()).toMatchObject({ drafts: [[-5, 0], [50, 60]], entries: [[0, 10]] });
  });

  it("keeps deleted time from coming back, until undone", async () => {
    await put("gone", accepted(0, 10, { status: "deleted", corrected: true }));
    expect((await review()).drafts).toEqual([[50, 60]]);
    const undo = () =>
      app.inject({ method: "DELETE", url: "/v1/entries/gone", headers: web });
    expect((await undo()).json()).toEqual({ removed: true });
    expect((await undo()).json()).toEqual({ removed: false });
    expect(await review()).toMatchObject({ drafts: [[0, 10], [50, 60]], entries: [] });
  });

  it("merges drafts and entries, including the idle time between them", async () => {
    await put("one", accepted(0, 10));
    const merged = accepted(0, 60, { corrected: true, replaces: ["one"] });
    expect((await put("merged", merged)).statusCode).toBe(200);
    expect((await put("merged", merged)).statusCode).toBe(200);
    expect(await review()).toMatchObject({ drafts: [], entries: [[0, 60]] });
  });

  it("relabels without losing the old time", async () => {
    await put("one", accepted(0, 10));
    await put("one", accepted(0, 10, { context: { key: "Client call" }, corrected: true }));
    expect((await review()).body.entries).toEqual([
      { id: "one", ...accepted(0, 10, { context: { key: "Client call" }, corrected: true }) },
    ]);
  });

  it("never counts the same time twice, but lets agents overlap the person", async () => {
    await put("one", accepted(0, 10));
    const clash = await put("two", accepted(5, 20));
    expect([clash.statusCode, clash.json().error.code]).toEqual([409, "overlap"]);
    // A failed merge must not remove what it meant to replace.
    await put("three", accepted(20, 30));
    expect((await put("two", accepted(5, 25, { replaces: ["one"] }))).statusCode).toBe(409);
    expect((await put("agent", accepted(0, 10, { actor: { type: "agent", id: "builder" } }))).statusCode).toBe(200);
    expect((await put("next", accepted(10, 20))).statusCode).toBe(200);
    expect((await review()).entries).toEqual([[0, 10], [0, 10], [10, 20], [20, 30]]);
  });

  it.each([
    ["a backwards range", accepted(10, 0)],
    ["an empty range", accepted(5, 5)],
    ["a very long range", accepted(0, 32 * 24 * 60)],
    ["an unknown field", accepted(0, 10, { note: "x" })],
    ["a bad time zone", accepted(0, 10, { timeZone: "Mars/Base" })],
    ["an agent with no ID", accepted(0, 10, { actor: { type: "agent" } })],
  ])("refuses %s", async (_name, body) => {
    expect((await put("bad", body)).statusCode).toBe(400);
    expect((await review()).entries).toEqual([]);
  });
});

describe("timers and notes", () => {
  const mark = (kind: string, minute: number, extra: object = {}) => ({
    id: `${kind}${minute}`,
    kind,
    at: T0 + minute * MIN,
    timeZone: "America/Chicago",
    actor: { type: "person" },
    ...(kind === "start" ? { context: { key: "Client call" } } : {}),
    ...(kind === "note" ? { text: "Fixed rounding" } : {}),
    ...extra,
  });
  const headers = () => ({ authorization: `Bearer ${token}` });
  const post = (marks: unknown[]) =>
    app.inject({ method: "POST", url: "/v1/marks", headers: headers(), payload: { marks } });
  const timer = async (query = "") => (await app.inject({ url: `/v1/timer${query}`, headers: headers() })).json();

  it("needs a token", async () => {
    const marks = await app.inject({ method: "POST", url: "/v1/marks", payload: { marks: [mark("stop", 1)] } });
    expect([marks.statusCode, (await app.inject({ url: "/v1/timer" })).statusCode]).toEqual([401, 401]);
  });

  it("runs one timer at a time, and a retry changes nothing", async () => {
    expect(await timer()).toEqual({});
    expect((await post([mark("start", 0)])).json()).toEqual({ added: 1, duplicates: 0 });
    expect((await post([mark("start", 0)])).json()).toEqual({ added: 0, duplicates: 1 });
    await post([mark("start", 10, { context: { key: "Other", branch: "x" } })]);
    expect(await timer()).toMatchObject({
      running: { context: { key: "Other", branch: "x" }, start: T0 + 10 * MIN },
      last: { context: { key: "Client call" }, start: T0, end: T0 + 10 * MIN },
    });
    await post([mark("stop", 15)]);
    const after = await timer();
    expect(after.running).toBeUndefined();
    expect(after.last.end).toBe(T0 + 15 * MIN);
  });

  it("keeps an agent's timer apart", async () => {
    await post([mark("start", 0, { actor: { type: "agent", id: "a&b" } })]);
    expect(await timer()).toEqual({});
    expect((await timer("?agent=a%26b")).running.actor).toEqual({ type: "agent", id: "a&b" });
  });

  it("offers a stopped timer for review in place of activity, and again after an undo", async () => {
    await send([event("a", 0), event("b", 10), event("c", 20)]);
    await post([mark("start", 5), mark("note", 6)]);
    const running = await review();
    expect(running.drafts).toEqual([[0, 5]]);
    expect(running.body.running).toHaveLength(1);
    expect(running.body.notes).toMatchObject([{ at: T0 + 6 * MIN, text: "Fixed rounding" }]);

    await post([mark("stop", 15)]);
    const stopped = await review();
    expect(stopped.drafts).toEqual([[5, 15], [0, 5], [15, 20]]);
    expect(stopped.body.drafts[0].source).toBe("timer");
    expect(stopped.body.running).toEqual([]);

    await put("one", accepted(5, 15));
    expect((await review()).drafts).toEqual([[0, 5], [15, 20]]);
    await app.inject({ method: "DELETE", url: "/v1/entries/one", headers: web });
    expect((await review()).drafts).toEqual(stopped.drafts);
  });

  it("ends the recorded session at a pause, without touching the timer", async () => {
    await send([event("a", 0), event("b", 5), event("c", 9), event("d", 12)]);
    expect((await review()).drafts).toEqual([[0, 12]]);
    await post([mark("pause", 5)]);
    expect((await review()).drafts).toEqual([[0, 5], [9, 12]]);

    await post([mark("start", 20), mark("pause", 25)]);
    expect((await timer()).running.start).toBe(T0 + 20 * MIN);
  });

  it("ends the recorded session at a break away from the computer, and says how long it was", async () => {
    await send([event("a", 0), event("b", 5), event("c", 13), event("d", 16)]);
    expect((await review()).drafts).toEqual([[0, 16]]);
    await post([mark("away", 5), mark("back", 13)]);
    const { drafts, body } = await review();
    expect(drafts).toEqual([[0, 5], [13, 16]]);
    expect([body.away, body.returns]).toEqual([[{ start: T0 + 5 * MIN, end: T0 + 13 * MIN }], [T0 + 13 * MIN]]);
  });

  it("says why recording stopped, and closing the editor changes no time", async () => {
    await send([event("a", 0), event("b", 5), event("c", 9), event("d", 12)]);
    await post([mark("closed", 5)]);
    expect((await review()).drafts).toEqual([[0, 12]]);
    await post([mark("pause", 5, { reason: "skipped" }), mark("pause", 12)]);
    const { drafts, body } = await review();
    expect(drafts).toEqual([[0, 5], [9, 12]]);
    expect(body.stops).toEqual([{ at: T0 + 5 * MIN, why: "closed" }, { at: T0 + 5 * MIN, why: "skipped" }, { at: T0 + 12 * MIN, why: "off" }]);
  });

  it("keeps a break shorter than the away limit", async () => {
    await send([event("a", 0), event("b", 5), event("c", 9), event("d", 12)]);
    await post([mark("away", 5), mark("back", 9)]);
    expect((await review()).drafts).toEqual([[0, 12]]);
  });

  it("does not offer a long timer's reviewed part again on a later day", async () => {
    const DAY = 24 * 60;
    await post([mark("start", -5 * DAY), mark("stop", 0)]);
    await put("first", accepted(-5 * DAY, -4 * DAY));
    expect((await review(-60, 60)).drafts).toEqual([[-4 * DAY, 0]]);
  });

  it("sets aside marks from a clock that runs ahead", async () => {
    await post([mark("start", 400), mark("note", 401)]);
    expect(await timer()).toEqual({});
    expect((await review()).body).toMatchObject({ running: [], notes: [], rejected: 2 });
    const [aside, ...others] = (await review()).body.setAside;
    expect(others).toEqual([]);
    expect(aside).toMatchObject({ count: 2, start: T0 + 400 * MIN, end: T0 + 401 * MIN });
    expect([typeof aside.device, aside.aheadMs > 0]).toEqual(["string", true]);
  });

  it.each([
    ["a start without a label", mark("start", 0, { context: undefined })],
    ["a note without text", mark("note", 0, { text: undefined })],
    ["a stop with a label", mark("stop", 0, { context: { key: "x" } })],
    ["a pause with a label", mark("pause", 0, { context: { key: "x" } })],
    ["being away with a label", mark("away", 0, { context: { key: "x" } })],
    ["coming back with text", mark("back", 0, { text: "x" })],
    ["an edit without text", mark("edit", 0, { target: "x" })],
    ["an edit of nothing", mark("edit", 0, { text: "x" })],
    ["a removal with text", mark("remove", 0, { target: "x", text: "x" })],
    ["a note with a target", mark("note", 0, { target: "x" })],
    ["an unknown kind", mark("nap", 0)],
    ["an unknown field", mark("stop", 0, { reason: "x" })],
    ["a stop with a reason", mark("stop", 0, { reason: "paused" })],
    ["a pause with an unknown reason", mark("pause", 0, { reason: "bored" })],
    ["an agent with no ID", mark("stop", 0, { actor: { type: "agent" } })],
  ])("refuses %s and saves nothing", async (_name, bad) => {
    expect((await post([mark("start", 1), bad])).statusCode).toBe(400);
    expect(await timer()).toEqual({});
  });
});

describe("bad requests", () => {
  it.each([
    ["an empty batch", []],
    ["too many events", Array.from({ length: 501 }, (_, i) => event(`e${i}`, 0))],
    ["an unknown field", [event("a", 0, { code: "secret source" })]],
    ["a device ID in the body", [event("a", 0, { deviceId: "someone-else" })]],
    ["a bad time zone", [event("a", 0, { timeZone: "Mars/Base" })]],
    ["an agent with no ID", [event("a", 0, { actor: { type: "agent" } })]],
    ["a person with an ID", [event("a", 0, { actor: { type: "person", id: "x" } })]],
    ["a fractional time", [event("a", 0.00001)]],
  ])("refuses %s and saves nothing", async (_name, events) => {
    const response = await send([event("good", 1), ...events].slice(events.length === 0 ? 1 : 0));
    expect(response.statusCode).toBe(400);
    expect(response.json().error.message).toBeTruthy();
    expect(store.eventsBetween(person, 0, T0 * 2)).toEqual([]);
  });

  it("refuses backwards and very long ranges", async () => {
    expect((await read(10, 5)).json().error.code).toBe("invalid_range");
    expect((await read(0, 100 * 24 * 60)).json().error.code).toBe("range_too_long");
  });
});

it("describes itself", async () => {
  const spec = (await app.inject("/openapi.json")).json();
  expect(Object.keys(spec.paths)).toEqual(expect.arrayContaining(["/health", "/v1/events", "/v1/sessions", "/v1/review", "/v1/entries/{id}", "/v1/marks", "/v1/timer"]));
  expect(spec.paths["/v1/events"].post.security).toContainEqual({ deviceToken: [] });
  // Every endpoint says what it does and has a group in the docs.
  for (const [path, methods] of Object.entries<Record<string, { summary?: string; tags?: string[] }>>(spec.paths)) {
    for (const [method, { summary, tags }] of Object.entries(methods)) expect([path, method, !!summary, tags?.length]).toEqual([path, method, true, 1]);
  }
});

it("serves docs that load nothing from other sites", async () => {
  const page = await app.inject("/docs/");
  expect(page.statusCode).toBe(200);
  expect(page.body).not.toMatch(/(src|href)="(https?:)?\/\//);
  expect(page.body).not.toMatch(/<style|<script>|style="/);
  expect(page.headers["content-security-policy"]).toMatch(/default-src 'self';.*img-src 'self' data:$/);
  const start = (await app.inject("/docs/static/swagger-initializer.js")).body;
  expect(start).toMatch(/validatorUrl: (null|false)/);
  expect((await app.inject("/docs/static/swagger-ui-bundle.js")).statusCode).toBe(200);
  expect((await app.inject("/health")).headers["content-security-policy"]).not.toContain("data:");
});

it("sends hardening headers, and HSTS only once a browser is on HTTPS", async () => {
  const plain = await app.inject("/health");
  expect(plain.headers["cross-origin-opener-policy"]).toBe("same-origin");
  expect(plain.headers["permissions-policy"]).toContain("geolocation=()");
  // No HSTS over plain HTTP, or a browser could be locked onto a server with no certificate.
  expect(plain.headers["strict-transport-security"]).toBeUndefined();
  const behindProxy = await app.inject({ url: "/health", headers: { "x-forwarded-proto": "https" } });
  expect(behindProxy.headers["strict-transport-security"]).toMatch(/max-age=\d+/);
  // Names below this one are not Kavri's to decide about.
  expect(behindProxy.headers["strict-transport-security"]).not.toContain("includeSubDomains");
});

it("keeps saved marks when a database from before pauses is opened", () => {
  const folder = mkdtempSync(join(tmpdir(), "kavri-"));
  const path = join(folder, "old.sqlite");
  try {
    const old = new DatabaseSync(path);
    for (const step of migrations.slice(0, 3)) old.exec(step);
    old.exec("PRAGMA user_version = 3; INSERT INTO devices VALUES ('d', 'laptop', 'x', 1, NULL)");
    const insert = old.prepare("INSERT INTO marks VALUES (?, ?, ?, ?, ?, 'UTC', NULL, ?, ?, ?)");
    insert.run("d", "s", "start", 10, 11, "app", "main", null);
    insert.run("d", "n", "note", 15, 16, null, null, "hi");
    insert.run("d", "e", "stop", 20, 21, null, null, null);
    old.close();

    const store = new Store(path);
    expect(store.timerMarks(null)).toMatchObject([
      { kind: "start", at: 10, receivedAt: 11, context: { key: "app", branch: "main" } },
      { kind: "stop", at: 20 },
    ]);
    expect(store.notesBetween(null, 0, 100)).toMatchObject([{ text: "hi", at: 15 }]);
    const pause = { id: "p", kind: "pause" as const, at: 30, timeZone: "UTC", actor: { type: "person" as const } };
    expect(store.addMarks("d", [pause], 30)).toBe(1);
    expect(store.pausesBetween(null, 0, 100)).toHaveLength(1);
    store.close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

it("keeps data after a restart and never writes the token to disk", () => {
  const folder = mkdtempSync(join(tmpdir(), "kavri-"));
  try {
    const path = join(folder, "test.sqlite");
    const first = new Store(path);
    const created = first.createDevice("laptop");
    first.close();
    expect(readFileSync(path).includes(created.token)).toBe(false);

    const second = new Store(path);
    expect(second.callerForDevice(created.token, 0)?.deviceId).toBe(created.device.id);
    second.close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
