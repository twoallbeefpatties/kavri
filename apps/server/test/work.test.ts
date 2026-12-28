import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { deleteOldActivity } from "../src/retention.js";
import { migrations, Store } from "../src/store.js";

const MIN = 60_000;
const DAY = 86_400_000;
/** A Monday. */
const WEEK = "2026-01-05";
const MONDAY = Date.UTC(2026, 0, 5);
const T0 = MONDAY + 15 * 60 * MIN;
const REPO = "github.com/owner/app";

type Headers = Record<string, string>;
let store: Store;
let app: FastifyInstance;
let now: number;
let zach: Headers;
let sam: Headers;
let zachId: string;
let samId: string;

const addPerson = (name: string, role: "owner" | "user") => {
  const user = store.createUser({ name, email: `${name}@example.com`, role, passwordHash: "x" }, now)!;
  return [user.id, { cookie: `kavri_session=${store.signIn(user.id, now)}` }] as const;
};

beforeEach(async () => {
  now = T0 + 300 * MIN;
  store = new Store(":memory:");
  app = await buildApp({ store, now: () => now });
  [zachId, zach] = addPerson("Zach", "owner");
  [samId, sam] = addPerson("Sam", "user");
});
afterEach(async () => {
  await app.close();
  store.close();
});

const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, headers: Headers, payload?: object) =>
  app.inject({ method, url: `/v1${url}`, headers: { host: "127.0.0.1:4170", ...headers }, ...(payload && { payload }) });
type Reply = Awaited<ReturnType<typeof call>>;
const code = (reply: Reply) => [reply.statusCode, reply.json().error?.code];
const add = async (path: string, body: object, headers = zach): Promise<string> => {
  const reply = await call("POST", path, headers, body);
  expect([reply.statusCode, reply.body]).toEqual([200, expect.any(String)]);
  return reply.json().id;
};
const entry = (from: number, to: number, more: object = {}) => ({
  status: "accepted",
  actor: { type: "person" },
  context: { key: "app" },
  start: T0 + from * MIN,
  end: T0 + to * MIN,
  timeZone: "UTC",
  corrected: false,
  ...more,
});
const save = (id: string, body: object, headers = zach) => call("PUT", `/entries/${id}`, headers, body);
const review = async (headers = zach) => (await call("GET", `/review?from=${T0 - DAY}&to=${T0 + DAY}`, headers)).json();
const catalog = async () => (await call("GET", "/catalog", zach)).json();
const taskNames = async () => (await catalog()).tasks.map((task: { name: string }) => task.name);
const submit = (headers = sam) => call("PUT", `/reviews/${WEEK}`, headers, { start: MONDAY, end: MONDAY + 7 * DAY });
const takeBack = () => call("DELETE", `/reviews/${WEEK}`, sam);
const reviews = async (headers: Headers) =>
  (await call("GET", "/reviews?from=2026-01-01&to=2026-02-01", headers)).json().reviews;

describe("clients, projects, and tasks", () => {
  it("link in one direction and cannot be deleted while something links to them", async () => {
    const clientId = await add("/clients", { name: " Acme " });
    const projectId = await add("/projects", { name: "Booking site", clientId, repos: [REPO] });
    const taskId = await add("/tasks", { name: "Reminders", projectId, personId: samId }, sam);
    await save("one", entry(0, 30, { taskId }));
    expect(await catalog()).toMatchObject({
      clients: [{ name: "Acme", contact: "", archived: false }],
      projects: [{ clientId, prefix: "BOOK", repos: [REPO] }],
      tasks: [{ key: "BOOK-1", projectId, personId: samId, column: "todo" }],
      people: [{ name: "Sam", active: true }, { name: "Zach" }],
    });
    for (const path of [`/clients/${clientId}`, `/projects/${projectId}`, `/tasks/${taskId}`]) {
      expect(code(await call("DELETE", path, zach))).toEqual([409, "in_use"]);
      expect((await call("PUT", path, zach, { archived: true })).statusCode).toBe(200);
    }
    const all = await catalog();
    expect([all.clients[0], all.projects[0], all.tasks[0]].map((item) => item.archived)).toEqual([true, true, true]);
    // The failed delete must not have dropped the project's repos.
    expect(all.projects[0].repos).toEqual([REPO]);

    // Deleted time is for nothing, so the task can go.
    await save("one", entry(0, 30, { status: "deleted", taskId }));
    expect((await call("DELETE", `/tasks/${taskId}`, zach)).statusCode).toBe(200);
    expect((await call("DELETE", `/projects/${projectId}`, zach)).statusCode).toBe(200);
    expect((await call("DELETE", `/clients/${clientId}`, zach)).statusCode).toBe(200);
  });

  it("never reuse a task key, and give each project its own", async () => {
    const first = await add("/projects", { name: "Booking" });
    const second = await add("/projects", { name: "Book club" });
    const gone = await add("/tasks", { name: "a", projectId: first });
    await call("DELETE", `/tasks/${gone}`, zach);
    await add("/tasks", { name: "b", projectId: first });
    const moved = await add("/tasks", { name: "c", projectId: second });
    await call("PUT", `/tasks/${moved}`, zach, { projectId: first });
    expect((await catalog()).tasks.map((task: { key: string }) => task.key)).toEqual(["BOOK-2", "BOOK2-1"]);
    expect(code(await call("POST", "/projects", zach, { name: "x", prefix: "book" }))).toEqual([409, "name_taken"]);
  });

  it("keep a repo in one project, and move its past time in when it is added", async () => {
    await save("one", entry(0, 30, { context: { key: REPO } }));
    await save("two", entry(30, 60));
    const projectId = await add("/projects", { name: "App", repos: [REPO] });
    const { entries } = await review();
    expect(entries.map((item: { projectId?: string }) => item.projectId)).toEqual([projectId, undefined]);
    expect(code(await call("POST", "/projects", zach, { name: "Other", repos: [REPO] }))).toEqual([409, "repo_taken"]);
    expect((await catalog()).projects).toHaveLength(1);
    for (const repo of ["https://user:pass@github.com/a/b", "git@github.com:a/b"]) {
      expect(code(await call("PUT", `/projects/${projectId}`, zach, { repos: [repo] }))).toEqual([400, "invalid_repo"]);
    }
  });

  it("order the board, and a move never changes time", async () => {
    const projectId = await add("/projects", { name: "App" });
    const [a, b, c] = [
      await add("/tasks", { name: "a", projectId }),
      await add("/tasks", { name: "b", projectId }),
      await add("/tasks", { name: "c", projectId }),
    ];
    await save("one", entry(0, 30, { taskId: c }));
    const before = await review();
    await call("PUT", `/tasks/${c}`, sam, { column: "todo", before: a });
    expect(await taskNames()).toEqual(["c", "a", "b"]);
    await call("PUT", `/tasks/${a}`, sam, { column: "done", before: null });
    expect(await taskNames()).toEqual(["c", "b", "a"]);
    await call("PUT", `/tasks/${b}`, sam, { name: "b2" });
    expect(await taskNames()).toEqual(["c", "b2", "a"]);
    expect(await review()).toEqual(before);
  });

  it("only owners change clients, projects, and plans, and devices reach nothing", async () => {
    const projectId = await add("/projects", { name: "App" });
    const plan = { personId: samId, projectId, week: WEEK, hours: 8 };
    for (const [method, path, body] of [
      ["POST", "/clients", { name: "x" }],
      ["PUT", `/projects/${projectId}`, { name: "x" }],
      ["DELETE", `/projects/${projectId}`, undefined],
      ["POST", "/work-types", { name: "x" }],
      ["PUT", "/plans", plan],
      ["PUT", `/people/${samId}/hours`, { weeklyHours: 1 }],
      ["POST", "/reviews/decide", { personId: samId, projectId, week: WEEK, status: "reviewed", submittedAt: 1 }],
    ] as const) {
      expect([path, ...code(await call(method, path, sam, body))]).toEqual([path, 403, "not_allowed"]);
    }
    const device = { authorization: `Bearer ${store.createDevice("laptop", zachId).token}` };
    for (const path of ["/catalog", "/task-times", `/time?from=1&to=2`]) {
      expect(code(await call("GET", path, device))).toEqual([403, "sign_in_needed"]);
      expect((await call("GET", path, {})).statusCode).toBe(401);
    }
    expect((await call("POST", "/clients", zach, { name: "x", color: "red" })).statusCode).toBe(400);
  });
});

describe("linking time", () => {
  it("takes the project from the task, and refuses links to nothing", async () => {
    const [one, two] = [await add("/projects", { name: "One" }), await add("/projects", { name: "Two" })];
    const taskId = await add("/tasks", { name: "a", projectId: one });
    const workTypeId = await add("/work-types", { name: "Coding" });
    const saved = await save("one", entry(0, 30, { projectId: two, taskId, workTypeId }));
    expect(saved.json()).toMatchObject({ projectId: one, taskId, workTypeId });
    await call("PUT", `/tasks/${taskId}`, zach, { projectId: two });
    expect((await review()).entries).toMatchObject([{ projectId: two, taskId, workTypeId }]);
    for (const link of [{ projectId: "x" }, { taskId: "x" }, { workTypeId: "x" }]) {
      expect((await save("two", entry(60, 90, link))).statusCode).toBe(404);
    }
  });

  it("only suggests a task from the branch or repo, until someone accepts it", async () => {
    const projectId = await add("/projects", { name: "Booking", repos: [REPO] });
    const taskId = await add("/tasks", { name: "a", projectId });
    const send = (id: string, minute: number, context: object) => ({
      id,
      at: T0 + minute * MIN,
      timeZone: "UTC",
      actor: { type: "person" },
      context: { key: REPO, ...context },
    });
    const device = { authorization: `Bearer ${store.createDevice("laptop", zachId).token}` };
    const events = [0, 5].map((minute) => send(`a${minute}`, minute, { branch: "feature/book-1-reminders" }));
    events.push(...[60, 65].map((minute) => send(`b${minute}`, minute, { branch: "book-12" })));
    await call("POST", "/events", device, { events });
    const { drafts, entries } = await review();
    expect(entries).toEqual([]);
    expect(drafts).toMatchObject([{ projectId, taskId }, { projectId }]);
    expect(drafts[1]).not.toHaveProperty("taskId");
    expect((await call("GET", "/task-times", zach)).json().tasks).toEqual([]);
    // An archived task is not suggested.
    await call("PUT", `/tasks/${taskId}`, zach, { archived: true });
    expect((await review()).drafts[0]).not.toHaveProperty("taskId");
  });

  it("carries a timer's task to the time it records", async () => {
    const projectId = await add("/projects", { name: "Booking" });
    const taskId = await add("/tasks", { name: "a", projectId });
    const mark = (id: string, kind: string, minute: number, more: object = {}) => ({
      id,
      kind,
      at: T0 + minute * MIN,
      timeZone: "UTC",
      actor: { type: "person" },
      ...more,
    });
    const start = mark("s", "start", 0, { context: { key: "app" }, taskId });
    expect((await call("POST", "/marks", zach, { marks: [start] })).statusCode).toBe(200);
    expect((await call("GET", "/timer", zach)).json().running).toMatchObject({ taskId });
    await call("POST", "/marks", zach, { marks: [mark("e", "stop", 30)] });
    expect((await review()).drafts).toMatchObject([{ source: "timer", projectId, taskId }]);
    expect(code(await call("DELETE", `/tasks/${taskId}`, zach))).toEqual([409, "in_use"]);
    expect((await call("POST", "/marks", zach, { marks: [mark("y", "stop", 40, { taskId })] })).statusCode).toBe(400);
    // The task may have been deleted while the start waited on an offline device.
    const lost = await call("POST", "/marks", zach, { marks: [mark("x", "start", 40, { context: { key: "app" }, taskId: "gone" })] });
    expect(lost.json()).toEqual({ added: 1, duplicates: 0, unlinked: 1 });
    const { running } = (await call("GET", "/timer", zach)).json();
    expect(running).toMatchObject({ context: { key: "app" }, start: T0 + 40 * MIN });
    expect(running).not.toHaveProperty("taskId");
  });

  it("tells a device which tasks it can time, and nothing else about work", async () => {
    const projectId = await add("/projects", { name: "Booking", repos: [REPO] });
    const old = await add("/projects", { name: "Old" });
    await add("/tasks", { name: "Mine", projectId, personId: samId });
    await add("/tasks", { name: "Zach's", projectId, personId: zachId });
    const archived = await add("/tasks", { name: "Gone", projectId });
    await add("/tasks", { name: "Old", projectId: old });
    await call("PUT", `/tasks/${archived}`, zach, { archived: true });
    await call("PUT", `/projects/${old}`, zach, { archived: true });
    const device = { authorization: `Bearer ${store.createDevice("laptop", samId).token}` };
    const { tasks } = (await call("GET", "/timer-tasks", device)).json();
    expect(tasks.map((task: { name: string; mine: boolean }) => [task.name, task.mine])).toEqual([["Mine", true], ["Zach's", false]]);
    expect(tasks[0]).toEqual({ id: expect.any(String), key: "BOOK-1", name: "Mine", column: "todo", projectName: "Booking", repos: [REPO], mine: true });
    for (const path of ["/catalog", "/export"]) expect(code(await call("GET", path, device))).toEqual([403, "sign_in_needed"]);
  });

  it("shows each of a person's commits once, never as time, and never to anyone else", async () => {
    const [laptop, desktop] = ["laptop", "desktop"].map((name) => ({ authorization: `Bearer ${store.createDevice(name, samId).token}` }));
    const commit = (id: string, minute: number, more: object = {}) => ({
      id, kind: "commit", at: T0 + minute * MIN, timeZone: "UTC", actor: { type: "person" }, context: { key: "app" }, text: "Fix it", ...more,
    });
    const send = (who: object, ...marks: object[]) => call("POST", "/marks", who as never, { marks });
    expect((await send(laptop!, commit("abc1234", 5), commit("def5678", 6))).json()).toEqual({ added: 2, duplicates: 0 });
    // Another device saw one too, and a rebase made the other one again.
    await send(desktop!, commit("abc1234", 5), commit("fff0000", 6));
    const review = async (who: object) => (await call("GET", `/review?from=${T0}&to=${T0 + 60 * MIN}`, who as never)).json();
    const mine = await review(sam);
    expect(mine.commits).toEqual([
      { id: "abc1234", at: T0 + 5 * MIN, context: { key: "app" }, subject: "Fix it" },
      { id: "fff0000", at: T0 + 6 * MIN, context: { key: "app" }, subject: "Fix it" },
    ]);
    expect([mine.drafts, mine.notes, mine.running]).toEqual([[], [], []]);
    expect((await review(zach)).commits).toEqual([]);
    for (const bad of [commit("not a hash", 5), commit("abc1234", 5, { text: undefined }), commit("abc1234", 5, { context: undefined })]) {
      expect(code(await send(laptop!, bad))).toEqual([400, "invalid_mark"]);
    }
  });

  it("imports many entries, never over others, and takes them back", async () => {
    const taskId = await add("/tasks", { name: "Mine", projectId: await add("/projects", { name: "Booking", needsReview: true }) });
    await save("mine", entry(0, 30));
    const post = (who: typeof zach, ...entries: object[]) => call("POST", "/entries/import", who, { entries });
    const rows = [{ id: "a", ...entry(30, 60, { taskId }) }, { id: "b", ...entry(10, 40) }, { id: "c", ...entry(60, 90) }, { id: "mine", ...entry(200, 230) }];
    expect((await post(zach, ...rows)).json()).toEqual({ added: 2, skipped: [{ id: "b", reason: "overlap" }, { id: "mine", reason: "known" }] });
    expect((await post(zach, ...rows)).json().added).toBe(0);
    // Someone else's IDs are taken, but their time is not in the way.
    expect((await post(sam, { id: "a", ...entry(30, 60) }, { id: "s", ...entry(30, 60) })).json()).toEqual({ added: 1, skipped: [{ id: "a", reason: "known" }] });
    // One bad entry stops them all.
    expect(code(await post(zach, { id: "d", ...entry(100, 110) }, { id: "e", ...entry(120, 110) }))).toEqual([400, "invalid_range"]);
    expect((await post(zach, { id: "d", ...entry(100, 110), extra: 1 })).statusCode).toBe(400);

    await call("PUT", `/reviews/${WEEK}`, zach, { start: MONDAY, end: MONDAY + 7 * DAY });
    expect((await post(zach, { id: "f", ...entry(100, 110, { taskId }) })).json().skipped).toEqual([{ id: "f", reason: "locked" }]);
    expect((await call("POST", "/entries/remove", sam, { ids: ["c", "s"] })).json()).toEqual({ removed: 1 });
    expect((await call("POST", "/entries/remove", zach, { ids: ["a", "c", "none"] })).json()).toEqual({ removed: 1 });
  });

  it("lets each person choose their idle time, for what is recorded from then on", async () => {
    const send = (who: string, ...minutes: number[]) =>
      store.addEvents(store.createDevice(`d${minutes[0]}`, who).device.id, minutes.map((minute) => ({
        id: `e${minute}`, at: T0 + minute * MIN, timeZone: "UTC", actor: { type: "person" as const }, context: { key: "app" },
      })), now + DAY);
    const at = now;
    const drafts = async (who: typeof zach) =>
      (await call("GET", `/review?from=${T0}&to=${T0 + DAY}`, who)).json().drafts.map((draft: { start: number; end: number }) => [(draft.start - T0) / MIN, (draft.end - T0) / MIN]);
    const chosen = (at - T0) / MIN;
    send(zachId, 0, 10, 30, 40, chosen + 5, chosen + 30);
    send(samId, chosen + 5, chosen + 30);
    expect((await call("PUT", "/me", zach, { idleMinutes: 30 })).json()).toMatchObject({ idleMinutes: 30 });
    expect(await drafts(zach)).toEqual([[0, 10], [30, 40], [chosen + 5, chosen + 30]]);
    expect(await drafts(sam)).toEqual([]);
    expect((await call("GET", `/review?from=0&to=1`, sam)).json().idleMinutes).toBe(15);
    for (const body of [{}, { idleMinutes: 4 }, { idleMinutes: 121 }, { idleMinutes: 9.5 }]) {
      expect((await call("PUT", "/me", zach, body)).statusCode).toBe(400);
    }
    expect((await call("GET", "/export", zach)).json().person.idleTimes).toEqual([{ since: at, minutes: 30 }]);
  });

  it("lets each person choose their away limit, for what is recorded from then on", async () => {
    const chosen = Math.round((now - T0) / MIN);
    const send = (who: string) => {
      const { id } = store.createDevice("watching", who).device;
      const person = { type: "person" as const };
      const break_ = (from: number) => [from - 5, from, from + 8, from + 10].map((minute) => ({
        id: `e${minute}`, at: T0 + minute * MIN, timeZone: "UTC", actor: person, context: { key: "app" },
      }));
      store.addEvents(id, [...break_(10), ...break_(chosen + 10)], now + DAY);
      store.addMarks(id, [10, chosen + 10].flatMap((from) => [
        { id: `a${from}`, kind: "away" as const, at: T0 + from * MIN, timeZone: "UTC", actor: person },
        { id: `b${from}`, kind: "back" as const, at: T0 + (from + 8) * MIN, timeZone: "UTC", actor: person },
      ]), now + DAY);
    };
    const count = async (who: typeof zach) => (await call("GET", `/review?from=${T0}&to=${T0 + DAY}`, who)).json().drafts.length;
    send(zachId);
    expect([await count(zach), (await call("GET", `/review?from=${T0}&to=${T0 + DAY}`, sam)).json().away]).toEqual([4, []]);
    expect((await call("PUT", "/me", zach, { awayMinutes: 10 })).json()).toMatchObject({ awayMinutes: 10, idleMinutes: 15 });
    expect(await count(zach)).toBe(3);
    send(samId);
    expect([await count(sam), (await call("GET", "/review?from=0&to=1", sam)).json().awayMinutes]).toEqual([4, 5]);
    for (const awayMinutes of [2, 121, 4.5]) expect((await call("PUT", "/me", zach, { awayMinutes })).statusCode).toBe(400);
    expect((await call("GET", "/export", zach)).json().person.awayLimits).toEqual([{ since: now, minutes: 10 }]);
  });

  it("exports everything about one person, and nothing about another", async () => {
    const projectId = await add("/projects", { name: "Booking", needsReview: true });
    await save("zachs", entry(0, 30, { projectId }));
    expect((await call("PUT", "/entries/sams", sam, entry(0, 45, { projectId }))).statusCode).toBe(200);
    store.addEvents(store.createDevice("sam laptop", samId).device.id, [
      { id: "secret", at: T0, timeZone: "UTC", actor: { type: "person" }, context: { key: "sams-repo" } },
    ], now);
    await call("PUT", `/reviews/${WEEK}`, sam, { start: MONDAY, end: MONDAY + 7 * DAY });
    const reply = await call("GET", "/export", zach);
    expect(reply.headers["content-disposition"]).toBe('attachment; filename="kavri-export-2026-01-05.json"');
    const mine = reply.json();
    expect(mine).toMatchObject({ format: "kavri-export", version: 1, person: { id: zachId, weeklyHours: 40 }, entries: [{ id: "zachs", projectId }], projects: [{ name: "Booking" }] });
    expect([mine.activity, mine.reviews]).toEqual([[], []]);
    expect(reply.body).not.toMatch(/sams|hash|password/i);
    const sams = (await call("GET", "/export", sam)).json();
    expect(sams).toMatchObject({ entries: [{ id: "sams" }], activity: [{ context: { key: "sams-repo" } }], reviews: [{ status: "submitted" }] });
  });

  it("counts agent time on a task apart from people's", async () => {
    const taskId = await add("/tasks", { name: "a", projectId: await add("/projects", { name: "App" }) });
    await save("mine", entry(0, 30, { taskId }));
    await save("agents", entry(0, 50, { taskId, actor: { type: "agent", id: "claude" } }));
    expect((await call("GET", "/task-times", zach)).json().tasks).toEqual([
      { taskId, person: 30 * MIN, agent: 50 * MIN },
    ]);
    expect((await call("GET", `/time?task=${taskId}`, zach)).json().entries).toMatchObject([{ id: "mine" }]);
  });
});

describe("review", () => {
  let client: string;
  let free: string;
  beforeEach(async () => {
    client = await add("/projects", { name: "Client work", needsReview: true });
    free = await add("/projects", { name: "Own work" });
  });
  const seen = async (headers: Headers) =>
    (await call("GET", `/time?from=${T0 - DAY}&to=${T0 + DAY}`, headers)).json().entries.map((item: { id: string }) => item.id);
  const decide = (status: string, submittedAt: number, more = {}) =>
    call("POST", "/reviews/decide", zach, { personId: samId, projectId: client, week: WEEK, status, submittedAt, ...more });

  it("is off for a project until someone turns it on", async () => {
    expect((await catalog()).projects.map((item: { needsReview: boolean }) => item.needsReview)).toEqual([true, false]);
    await save("own", entry(0, 30, { projectId: free }), sam);
    await save("loose", entry(30, 60), sam);
    expect(code(await submit())).toEqual([409, "nothing_to_submit"]);
    expect((await save("own", entry(0, 20, { projectId: free }), sam)).statusCode).toBe(200);
  });

  it("shows an owner only what was submitted, and only on projects that ask for it", async () => {
    const taskId = await add("/tasks", { name: "a", projectId: client });
    const freeTask = await add("/tasks", { name: "b", projectId: free });
    await save("shared", entry(0, 30, { taskId }), sam);
    await save("own", entry(30, 40, { taskId: freeTask }), sam);
    await save("loose", entry(40, 50), sam);
    await save("deleted", entry(50, 60, { status: "deleted", taskId }), sam);
    await save("agents", entry(0, 30, { taskId, actor: { type: "agent", id: "claude" } }), sam);
    expect(await seen(zach)).toEqual([]);
    expect((await submit()).statusCode).toBe(200);
    expect(await seen(zach)).toEqual(["shared"]);
    for (const [task, ids] of [[taskId, ["shared"]], [freeTask, []]] as const) {
      const { entries } = (await call("GET", `/time?task=${task}`, zach)).json();
      expect(entries.map((item: { id: string }) => item.id)).toEqual(ids);
    }
    expect((await call("GET", "/task-times", zach)).json().tasks).toEqual([{ taskId, person: 30 * MIN, agent: 0 }]);
    expect(await reviews(zach)).toMatchObject([{ personId: samId, projectId: client, status: "submitted", total: 30 * MIN }]);
    // Raw activity and drafts stay private.
    expect((await review(zach)).entries).toEqual([]);

    // It works one way: a user sees nothing of what an owner submitted.
    await save("zachs", entry(0, 30, { taskId }));
    await submit(zach);
    expect(await seen(sam)).toEqual(["shared", "own", "loose"]);
    expect(await reviews(sam)).toHaveLength(1);

    const { submittedAt } = (await reviews(sam))[0];
    expect((await decide("returned", submittedAt, { note: "Fix" })).statusCode).toBe(200);
    expect(await seen(zach)).toEqual(["zachs"]);
    expect(await reviews(sam)).toMatchObject([{ status: "returned", note: "Fix", decidedBy: zachId }]);
    expect((await reviews(zach)).map((item: { personId: string }) => item.personId)).toEqual([zachId]);
  });

  it("never exposes time because the setting changed later", async () => {
    await save("shared", entry(0, 30, { projectId: client }), sam);
    await save("own", entry(30, 40, { projectId: free }), sam);
    await submit();
    await call("PUT", `/projects/${free}`, zach, { needsReview: true });
    expect(await seen(zach)).toEqual(["shared"]);
    expect((await submit()).statusCode).toBe(200);
    expect(await seen(zach)).toEqual(["shared", "own"]);
    // Turning it off gives back what was waiting, and keeps what was reviewed.
    await decide("reviewed", now);
    await call("PUT", `/projects/${free}`, zach, { needsReview: false });
    await call("PUT", `/projects/${client}`, zach, { needsReview: false });
    expect(await seen(zach)).toEqual(["shared"]);
    expect((await save("own", entry(30, 45, { projectId: free }), sam)).statusCode).toBe(200);
  });

  it("takes later time in a week that was reviewed before review was turned off and on", async () => {
    await save("one", entry(0, 30, { projectId: client }), sam);
    await submit();
    await decide("reviewed", now);
    await call("PUT", `/projects/${client}`, zach, { needsReview: false });
    await call("PUT", `/projects/${client}`, zach, { needsReview: true });
    // Nothing new yet, so what was reviewed stays reviewed.
    expect(code(await submit())).toEqual([409, "nothing_to_submit"]);
    expect((await save("two", entry(60, 90, { projectId: client }), sam)).statusCode).toBe(200);
    expect((await submit()).statusCode).toBe(200);
    expect(await reviews(zach)).toMatchObject([{ status: "submitted", decidedBy: null, total: 60 * MIN }]);
    // Taking it back would unlock what was reviewed.
    expect(code(await takeBack())).toEqual([409, "reviewed_before"]);
    expect(code(await save("one", entry(0, 20, { projectId: client }), sam))).toEqual([409, "time_locked"]);
    await decide("returned", now);
    expect((await submit()).statusCode).toBe(200);
    expect((await takeBack()).statusCode).toBe(200);
  });

  it("locks submitted time against every kind of change, and nothing else", async () => {
    const taskId = await add("/tasks", { name: "a", projectId: client });
    const moving = await add("/tasks", { name: "b", projectId: free });
    await save("in", entry(0, 30, { taskId }), sam);
    await save("other", entry(30, 60, { taskId: moving }), sam);
    await save("loose", entry(60, 90, { context: { key: REPO } }), sam);
    await save("later", entry(7 * 24 * 60, 7 * 24 * 60 + 30, { projectId: client }), sam);
    await submit();
    const locked = [409, "time_locked"];
    const far = 8 * 24 * 60;
    expect(code(await save("in", entry(0, 20), sam))).toEqual(locked);
    expect(code(await save("new", entry(100, 120, { projectId: client }), sam))).toEqual(locked);
    expect(code(await save("later", entry(100, 120, { projectId: client }), sam))).toEqual(locked);
    expect(code(await save("other", entry(30, 60, { projectId: client }), sam))).toEqual(locked);
    expect(code(await save("moved", entry(far, far + 5, { replaces: ["in"] }), sam))).toEqual(locked);
    expect(code(await call("DELETE", "/entries/in", sam))).toEqual(locked);
    // Neither out of a submitted week, nor into one.
    expect(code(await call("PUT", `/tasks/${taskId}`, zach, { projectId: free }))).toEqual(locked);
    expect(code(await call("PUT", `/tasks/${moving}`, zach, { projectId: client }))).toEqual(locked);
    await call("PUT", `/projects/${client}`, zach, { repos: [REPO] });
    const { entries } = await review(sam);
    expect(entries.map((item: { projectId?: string }) => item.projectId)).toEqual([client, free, undefined]);

    // The same week carries on for other projects, agents, and people.
    expect((await save("other", entry(30, 55, { projectId: free }), sam)).statusCode).toBe(200);
    expect((await save("new", entry(100, 120), sam)).statusCode).toBe(200);
    const agent = { projectId: client, actor: { type: "agent", id: "claude" } };
    expect((await save("agents", entry(0, 30, agent), sam)).statusCode).toBe(200);
    expect((await save("zachs", entry(0, 30, { projectId: client }))).statusCode).toBe(200);

    expect((await takeBack()).statusCode).toBe(200);
    expect((await save("in", entry(0, 20, { taskId }), sam)).statusCode).toBe(200);
  });

  it("is decided as it was seen, and reviewed time can only be sent back", async () => {
    await save("one", entry(0, 30, { projectId: client }), sam);
    await submit();
    expect(code(await submit())).toEqual([409, "nothing_to_submit"]);
    const first = now;
    await takeBack();
    now += 1000;
    await submit();
    expect(code(await decide("reviewed", first))).toEqual([409, "review_changed"]);
    expect((await decide("reviewed", now)).statusCode).toBe(200);
    expect(code(await takeBack())).toEqual([409, "not_waiting"]);
    expect((await decide("returned", now)).statusCode).toBe(200);
    expect((await submit()).statusCode).toBe(200);
  });

  it("covers one week from Monday, in any time zone", async () => {
    await save("one", entry(0, 30, { projectId: client }), sam);
    const put = (week: string, start: number, end: number) => call("PUT", `/reviews/${week}`, sam, { start, end });
    const end = MONDAY + 7 * DAY;
    expect(code(await put("2026-01-06", MONDAY, end))).toEqual([400, "invalid_date"]);
    expect(code(await put("2026-02-31", MONDAY, end))).toEqual([400, "invalid_date"]);
    expect(code(await put(WEEK, MONDAY, end + 2 * DAY))).toEqual([400, "invalid_range"]);
    expect(code(await put(WEEK, MONDAY - DAY, end - DAY))).toEqual([400, "invalid_range"]);
    // Auckland, 13 hours ahead, and Honolulu, 10 hours behind.
    for (const shift of [-13, 10]) {
      expect((await put(WEEK, MONDAY + shift * 60 * MIN, end + shift * 60 * MIN)).statusCode).toBe(200);
      await takeBack();
    }
  });
});

describe("plans", () => {
  it("show people their own, and owners everyone's", async () => {
    const projectId = await add("/projects", { name: "App" });
    const plan = { personId: samId, projectId, week: WEEK, hours: 12.5 };
    expect((await call("PUT", "/plans", zach, plan)).statusCode).toBe(200);
    await call("PUT", "/plans", zach, { ...plan, personId: zachId, hours: 5 });
    await call("PUT", `/people/${samId}/hours`, zach, { weeklyHours: 32 });
    const get = async (headers: Headers) => (await call("GET", "/plans?from=2026-01-01&to=2026-02-01", headers)).json();
    expect(await get(sam)).toEqual({
      people: [{ id: samId, name: "Sam", weeklyHours: 32 }],
      plans: [plan],
    });
    expect((await get(zach)).plans).toHaveLength(2);
    await call("PUT", "/plans", zach, { ...plan, hours: 0 });
    expect((await get(sam)).plans).toEqual([]);
  });
});

it("upgrades a database that has accounts and time, and changes none of it", async () => {
  const folder = mkdtempSync(join(tmpdir(), "kavri-"));
  const path = join(folder, "old.sqlite");
  try {
    const old = new DatabaseSync(path);
    for (const step of migrations.slice(0, 5)) old.exec(step);
    const columns = (table: string) =>
      old.prepare(`PRAGMA table_info(${table})`).all().map((column) => String(column.name)).join(", ");
    old.exec(`PRAGMA user_version = 5;
      INSERT INTO users (id, email, name, role, created_at) VALUES ('u', 'u@x', 'U', 'owner', 1);
      INSERT INTO entries (id, status, start_at, end_at, time_zone, context_key, corrected, created_at, updated_at, user_id)
        VALUES ('t', 'accepted', 10, 20, 'UTC', 'app', 0, 1, 1, 'u');`);
    const rows = (db: DatabaseSync, list: string) => db.prepare(`SELECT ${list} FROM entries`).all();
    const list = columns("entries");
    const before = rows(old, list);
    old.close();
    const upgraded = new Store(path);
    expect(upgraded.entriesBetween("u", 0, 100)).toHaveLength(1);
    expect(upgraded.work.hours("u")).toEqual([{ id: "u", name: "U", weeklyHours: 40 }]);
    upgraded.close();
    const after = new DatabaseSync(path);
    expect(rows(after, list)).toEqual(before);
    after.close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

it("keeps every timer, note, and task link when commits are allowed", () => {
  const folder = mkdtempSync(join(tmpdir(), "kavri-"));
  const path = join(folder, "old.sqlite");
  try {
    const old = new DatabaseSync(path);
    for (const step of migrations.slice(0, 6)) old.exec(step);
    old.exec(`PRAGMA user_version = 6;
      INSERT INTO users (id, email, name, role, created_at) VALUES ('u', 'u@x', 'U', 'owner', 1);
      INSERT INTO devices (id, name, token_hash, created_at, user_id) VALUES ('d', 'laptop', 'h', 1, 'u');
      INSERT INTO projects (id, name, prefix, created_at) VALUES ('p', 'P', 'P', 1);
      INSERT INTO tasks (id, key, project_id, name, board_column, position, created_at) VALUES ('t', 'P-1', 'p', 'T', 'todo', 1, 1);
      INSERT INTO marks (device_id, id, kind, at, received_at, time_zone, context_key, branch, text, task_id) VALUES
        ('d', 'z', 'start', 10, 11, 'UTC', 'app', 'main', NULL, 't'), ('d', 'a', 'note', 12, 13, 'UTC', NULL, NULL, 'hi', NULL),
        ('d', 'b', 'pause', 13, 13, 'UTC', NULL, NULL, NULL, NULL), ('d', 'c', 'stop', 14, 15, 'UTC', NULL, NULL, NULL, NULL);`);
    const before = old.prepare("SELECT * FROM marks ORDER BY rowid").all();
    old.close();
    const upgraded = new Store(path);
    expect(upgraded.timerMarks("u")).toMatchObject([{ kind: "start", taskId: "t", context: { key: "app", branch: "main" } }, { kind: "stop" }]);
    upgraded.close();
    const after = new DatabaseSync(path);
    expect(after.prepare("SELECT * FROM marks ORDER BY rowid").all()).toEqual(before.map((row) => ({ ...row, target: null, reason: null, started_at: null })));
    after.close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

it("forgets days off, and keeps the plans and hours beside them", () => {
  const folder = mkdtempSync(join(tmpdir(), "kavri-"));
  const path = join(folder, "old.sqlite");
  try {
    const old = new DatabaseSync(path);
    const last = migrations.findIndex((step) => step.includes("DROP TABLE time_off"));
    for (const step of migrations.slice(0, last)) old.exec(step);
    old.exec(`PRAGMA user_version = ${last};
      INSERT INTO users (id, email, name, role, created_at, weekly_hours, days_off) VALUES ('u', 'u@x', 'U', 'owner', 1, 32, 25);
      INSERT INTO projects (id, name, prefix, created_at) VALUES ('p', 'P', 'P', 1);
      INSERT INTO plans (user_id, project_id, week, hours) VALUES ('u', 'p', '2026-01-05', 12);
      INSERT INTO time_off (id, user_id, kind, first_day, last_day, status, decided_by, decided_at, created_at)
        VALUES ('o', 'u', 'Vacation', '2026-01-05', '2026-01-07', 'approved', 'u', 1, 1);`);
    old.close();
    const upgraded = new Store(path);
    expect(upgraded.work.hours("u")).toEqual([{ id: "u", name: "U", weeklyHours: 32 }]);
    expect(upgraded.work.plans("u", "2026-01-01", "2026-02-01")).toEqual([{ personId: "u", projectId: "p", week: "2026-01-05", hours: 12 }]);
    upgraded.close();
    const after = new DatabaseSync(path);
    expect(after.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%time_off%' OR sql LIKE '%days_off%'").all()).toEqual([]);
    expect(after.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    after.close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

describe("recorded time", () => {
  const record = (minutes: number[], headers = zach, key = REPO) =>
    call("POST", "/events", headers, {
      events: minutes.map((at) => ({ id: `${key}-${at}`, at: T0 + at * MIN, timeZone: "UTC", actor: { type: "person" }, context: { key } })),
    });
  const ranges = (items: { start: number; end: number }[]) => items.map(({ start, end }) => [(start - T0) / MIN, (end - T0) / MIN]);
  const seen = async (headers = zach) => {
    const { drafts, entries } = await review(headers);
    return { drafts: ranges(drafts), entries: ranges(entries) };
  };

  it("is accepted by itself once it is over, unless its project needs review", async () => {
    const projectId = await add("/projects", { name: "App", repos: [REPO] });
    const strict = await add("/projects", { name: "Strict", repos: ["strict"], needsReview: true });
    now = T0 + 25 * MIN;
    await record([0, 10, 20]);
    await record([0, 10], sam, "strict");
    expect((await review()).drafts).toMatchObject([{ projectId, toAccept: false }]);
    now = T0 + 60 * MIN;
    const { drafts, entries } = await review();
    expect(drafts).toEqual([]);
    expect(entries).toMatchObject([{ projectId, status: "accepted", automatic: true, corrected: false }]);
    expect(ranges(entries)).toEqual([[0, 20]]);
    // Asking again adds nothing, and nobody else's time is touched.
    expect(await seen()).toEqual({ drafts: [], entries: [[0, 20]] });
    expect((await review(sam)).drafts).toMatchObject([{ projectId: strict, toAccept: true }]);

    await call("PUT", `/projects/${strict}`, zach, { needsReview: false });
    expect(await seen(sam)).toEqual({ drafts: [], entries: [[0, 10]] });
  });

  it("waits while a device is still sending", async () => {
    await record([0, 10]);
    expect((await seen()).entries).toEqual([]);
    now += 6 * MIN;
    expect((await seen()).entries).toEqual([[0, 10]]);
  });

  it("gives way to time a person enters, and keeps the rest", async () => {
    await record([0, 10, 20, 30]);
    now += 6 * MIN;
    const [recorded] = (await review()).entries;
    expect((await save("mine", entry(10, 20))).statusCode).toBe(200);
    expect(await seen()).toEqual({ drafts: [], entries: [[0, 10], [10, 20], [20, 30]] });
    expect(code(await save("other", entry(15, 25)))).toEqual([409, "overlap"]);
    // Undo puts it back whole.
    await call("DELETE", "/entries/mine", zach);
    const { id, ...fields } = recorded;
    expect((await save(id, fields)).statusCode).toBe(200);
    expect(await seen()).toEqual({ drafts: [], entries: [[0, 30]] });
  });

  it("stays away after a person cut it off", async () => {
    await record([0, 10, 20, 30]);
    now += 6 * MIN;
    const { id, automatic: _, ...fields } = (await review()).entries[0];
    await save(id, { ...fields, end: T0 + 20 * MIN });
    await save("cut", { ...entry(20, 30), status: "deleted", automatic: true });
    expect(await seen()).toEqual({ drafts: [], entries: [[0, 20], [20, 30]] });
    expect((await save("later", entry(25, 40))).statusCode).toBe(200);
    expect((await review()).entries.map((item: { status: string }) => item.status)).toEqual(["accepted", "deleted", "accepted"]);
  });

  it("is worked out again when something arrives late", async () => {
    const send = (marks: [kind: string, at: number][]) =>
      call("POST", "/marks", zach, {
        marks: marks.map(([kind, at]) => ({ id: `${kind}${at}`, kind, at: T0 + at * MIN, timeZone: "UTC", actor: { type: "person" }, ...(kind === "start" && { context: { key: "timer" } }) })),
      });
    const settled = async () => {
      now += 6 * MIN;
      await review();
      return seen();
    };
    await record([0, 10, 20]);
    expect(await settled()).toEqual({ drafts: [], entries: [[0, 20]] });
    // Exactly the idle time later, so it is one session.
    await record([35, 45, 55, 65]);
    expect(await settled()).toEqual({ drafts: [], entries: [[0, 65]] });
    await send([["start", 25], ["stop", 50]]);
    expect(await settled()).toEqual({ drafts: [], entries: [[0, 25], [25, 50], [50, 65]] });
    await send([["pause", 12]]);
    expect(await settled()).toEqual({ drafts: [], entries: [[0, 10], [20, 25], [25, 50], [50, 65]] });
  });

  it("keeps what a person decided when something arrives late, and joins up when that is undone", async () => {
    await record([0, 10, 20, 30]);
    now += 6 * MIN;
    await review();
    await save("mine", entry(10, 20));
    await record([5, 15, 25], sam);
    await record([12, 28]);
    now += 6 * MIN;
    expect((await seen()).entries).toEqual([[0, 10], [10, 20], [20, 30]]);
    await call("DELETE", "/entries/mine", zach);
    expect((await seen()).entries).toEqual([[0, 30]]);
  });

  it("is never written over by an import", async () => {
    await record([0, 10, 20]);
    now += 6 * MIN;
    await review();
    const reply = await call("POST", "/entries/import", zach, { entries: [{ id: "csv", ...entry(1, 19) }] });
    expect(reply.json()).toEqual({ added: 0, skipped: [{ id: "csv", reason: "overlap" }] });
    expect((await seen()).entries).toEqual([[0, 20]]);
  });

  it("is saved in a week that was reviewed, once its project needs no review", async () => {
    const projectId = await add("/projects", { name: "App", repos: [REPO], needsReview: true });
    await save("one", entry(0, 30, { projectId }), sam);
    await submit();
    const [{ submittedAt }] = await reviews(zach);
    await call("POST", "/reviews/decide", zach, { personId: samId, projectId, week: WEEK, status: "reviewed", submittedAt });
    await call("PUT", `/projects/${projectId}`, zach, { needsReview: false });
    await record([60, 70], sam);
    now += 6 * MIN;
    expect(await seen(sam)).toEqual({ drafts: [], entries: [[0, 30], [60, 70]] });
    // What was reviewed still cannot change, and the owner sees no more than that.
    expect(code(await save("one", entry(0, 20, { projectId }), sam))).toEqual([409, "time_locked"]);
    expect((await call("GET", `/time?from=${T0}&to=${T0 + DAY}`, zach)).json().entries).toHaveLength(1);
    expect(await reviews(zach)).toMatchObject([{ status: "reviewed", total: 30 * MIN }]);
  });

  it("says what a running timer is for", async () => {
    const projectId = await add("/projects", { name: "App", repos: [REPO] });
    await call("POST", "/marks", zach, { marks: [{ id: "s", kind: "start", at: T0, timeZone: "UTC", actor: { type: "person" }, context: { key: REPO } }] });
    expect((await review()).running).toMatchObject([{ projectId, toAccept: false }]);
  });

  it("stands alone once its activity was deleted", async () => {
    await record([0, 10, 20]);
    now += 6 * MIN;
    await review();
    store.setKeepActivityDays(zachId, 7);
    expect(deleteOldActivity(store, now + 30 * DAY)).toBe(3);
    await record([21]);
    now += 6 * MIN;
    expect((await seen()).entries).toContainEqual([0, 20]);
  });
});

describe("changing notes and commits", () => {
  let made = 0;
  const mark = (kind: string, minute: number, more: object = {}, headers = zach) =>
    call("POST", "/marks", headers, {
      marks: [{ id: `m${made++}`, kind, at: T0 + minute * MIN, timeZone: "UTC", actor: { type: "person" }, ...more }],
    });
  const commit = (id: string, minute: number, text: string) => ({ id, kind: "commit", at: T0 + minute * MIN, timeZone: "UTC", actor: { type: "person" }, context: { key: REPO }, text });
  const send = (...marks: object[]) => call("POST", "/marks", zach, { marks });
  const texts = async (headers = zach) => (await review(headers)).notes.map(({ text }: { text: string }) => text);
  const subjects = async () => (await review()).commits.map(({ subject }: { subject: string }) => subject);

  it("edits, deletes, and restores a note, and a retry changes nothing", async () => {
    await mark("note", 5, { text: "Tpyo" });
    const target = (await review()).notes[0].id;
    const change = { id: "fix", target, text: "Typo" };
    await mark("edit", 200, change);
    expect(await texts()).toEqual(["Typo"]);
    now += MIN;
    await mark("edit", 201, { target, text: "Typo fixed" });
    expect((await mark("edit", 200, change)).json()).toEqual({ added: 0, duplicates: 1 });
    expect(await texts()).toEqual(["Typo fixed"]);
    now += MIN;
    await mark("remove", 202, { target });
    expect(await texts()).toEqual([]);
    now += MIN;
    await mark("restore", 203, { target });
    expect(await texts()).toEqual(["Typo fixed"]);
  });

  it("counts a change from a browser whose clock is wrong", async () => {
    await mark("note", 5, { text: "Before" });
    const target = (await review()).notes[0].id;
    await mark("edit", 5000, { target, text: "After" });
    expect(await texts()).toEqual(["After"]);
    expect((await review()).rejected).toBe(0);
  });

  it("never reaches another person's note", async () => {
    await mark("note", 5, { text: "Mine" });
    const target = (await review()).notes[0].id;
    await mark("edit", 6, { target, text: "Yours" }, sam);
    await mark("remove", 7, { target }, sam);
    expect([await texts(), await texts(sam)]).toEqual([["Mine"], []]);
  });

  it("shows a commit once after its message was changed", async () => {
    await send(commit("aaaaaaa", 5, "Fix the bgu"));
    now += MIN;
    await send(commit("aaaaaaa", 5, "Fix the bgu"), commit("bbbbbbb", 5, "Fix the bug"));
    expect(await subjects()).toEqual(["Fix the bug"]);
    // Another device tells of the old one much later.
    now += MIN;
    const other = store.createDevice("other", zachId).token;
    await call("POST", "/marks", { authorization: `Bearer ${other}` }, { marks: [commit("aaaaaaa", 5, "Fix the bgu")] });
    expect(await subjects()).toEqual(["Fix the bug"]);
  });

  it("keeps two commits made in the same second", async () => {
    await send(commit("aaaaaaa", 5, "One"), commit("bbbbbbb", 5, "Two"));
    expect(await subjects()).toEqual(["One", "Two"]);
  });

  it("deletes a commit, also after a rebase made it again", async () => {
    await send(commit("aaaaaaa", 5, "Secret"), commit("ccccccc", 9, "Other"));
    await mark("remove", 200, { target: "aaaaaaa" });
    expect(await subjects()).toEqual(["Other"]);
    now += MIN;
    await send(commit("bbbbbbb", 5, "Secret"));
    expect(await subjects()).toEqual(["Other"]);
  });

  it("leaves recorded time that was accepted by itself as it was", async () => {
    await call("POST", "/events", zach, { events: [0, 10, 20].map((at) => ({ id: `e${at}`, at: T0 + at * MIN, timeZone: "UTC", actor: { type: "person" }, context: { key: REPO } })) });
    await mark("note", 5, { text: "Note" });
    now += 6 * MIN;
    const { entries, notes } = await review();
    expect(entries).toHaveLength(1);
    await mark("edit", 10, { target: notes[0].id, text: "Changed" });
    expect((await review()).entries).toEqual(entries);
  });
});
