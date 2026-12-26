import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { Store } from "../src/store.js";
import { codeAt } from "../src/two-factor.js";

const MIN = 60_000;
const DAY = 86_400_000;
const MONDAY = Date.UTC(2026, 0, 5);
const T0 = MONDAY + 15 * 60 * MIN;
const NOW = T0 + 300 * MIN;
const REPO = "github.com/owner/app";

type Headers = Record<string, string>;
interface Who {
  id: string;
  web: Headers;
  device: Headers;
}
let store: Store;
let app: FastifyInstance;
let zach: Who;
let sam: Who;
let kim: Who;

const addPerson = (name: string, role: "owner" | "user"): Who => {
  const { id } = store.createUser({ name, email: `${name}@example.com`, role, passwordHash: "x" }, NOW)!;
  return { id, web: { cookie: `kavri_session=${store.signIn(id, NOW)}` }, device: { authorization: `Bearer ${store.createDevice("laptop", id).token}` } };
};
beforeEach(async () => {
  store = new Store(":memory:");
  app = await buildApp({ store, now: () => NOW });
  [zach, sam, kim] = [addPerson("Zach", "owner"), addPerson("Sam", "user"), addPerson("Kim", "user")];
});
afterEach(async () => {
  await app.close();
  store.close();
});

const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, headers: Headers, payload?: object) =>
  app.inject({ method, url: `/v1${url}`, headers, ...(payload && { payload }) });
type Reply = Awaited<ReturnType<typeof call>>;
const code = (reply: Reply) => [reply.statusCode, reply.json().error?.code];
const add = async (path: string, body: object, who = zach): Promise<string> => {
  const reply = await call("POST", path, who.web, body);
  expect(reply.json().error).toBeUndefined();
  return reply.json().id;
};
const entry = (from: number, to: number, more: object = {}) => ({
  status: "accepted", actor: { type: "person" }, context: { key: "app" }, start: T0 + from * MIN, end: T0 + to * MIN, timeZone: "UTC", corrected: false, ...more,
});
const save = async (who: Who, id: string, body: object) => expect((await call("PUT", `/entries/${id}`, who.web, body)).statusCode).toBe(200);
const range = (from = T0 - DAY, to = T0 + DAY) => `from=${from}&to=${to}`;
const entries = async (who: Who) => (await call("GET", `/review?${range()}`, who.web)).json().entries as { id: string; projectId?: string; taskId?: string; workTypeId?: string; corrected: boolean; automatic?: boolean }[];
const catalog = async (who: Who) => (await call("GET", "/catalog", who.web)).json();
const names = (items: { name: string }[]) => items.map(({ name }) => name).sort();
const event = (id: string, minute: number, key = REPO) => ({ id, at: T0 + minute * MIN, timeZone: "UTC", actor: { type: "person" }, context: { key } });

describe("a list of devices", () => {
  it("says when each last recorded, only to the person it belongs to", async () => {
    const days = (count: number) => Array.from({ length: count }, (_, i) => ({ ...event(`e${i}`, 0), at: T0 - i * DAY }));
    await call("POST", "/events", sam.device, { events: days(4) });
    await call("POST", "/events", kim.device, { events: days(2) });
    const mine = async (who: Who) => (await call("GET", "/devices", who.web)).json().devices;
    expect(await mine(sam)).toMatchObject([{ lastRecordedAt: T0, regular: true }]);
    expect(await mine(kim)).toMatchObject([{ lastRecordedAt: T0, regular: false }]);
    expect(await mine(zach)).toMatchObject([{ lastRecordedAt: null, regular: false }]);
    const [shown] = (await call("GET", `/people/${sam.id}`, zach.web)).json().devices;
    expect(shown).not.toHaveProperty("lastRecordedAt");
    expect(shown).not.toHaveProperty("lastSeenAt");
  });
});

describe("an AI agent's token", () => {
  const add = async (who: Who, forPerson = false) => {
    const reply = await call("POST", "/devices", who.web, { name: "claude", agent: { forPerson, days: 30 } });
    expect(reply.json().device.agent).toEqual({ id: "claude", forPerson, expiresAt: NOW + 30 * DAY });
    return { authorization: `Bearer ${reply.json().token}` };
  };
  const mark = (kind: string, actor: object, more: object = {}) => ({ marks: [{ id: `${kind}${JSON.stringify(actor)}`, kind, at: T0, timeZone: "UTC", actor, ...more }] });
  const self = { type: "agent", id: "claude" };

  it("records as itself only, and as the person if they allowed it", async () => {
    const [shy, trusted] = [await add(sam), await add(kim, true)];
    const start = (actor: object) => mark("start", actor, { context: { key: "app" } });
    expect((await call("POST", "/marks", shy, start(self))).statusCode).toBe(200);
    expect(code(await call("POST", "/marks", shy, start({ type: "person" })))).toEqual([403, "not_allowed"]);
    expect(code(await call("POST", "/marks", trusted, start({ type: "agent", id: "other" })))).toEqual([403, "not_allowed"]);
    expect((await call("POST", "/marks", trusted, start({ type: "person" }))).statusCode).toBe(200);
    // Not even then what only a computer can tell.
    expect(code(await call("POST", "/marks", trusted, mark("pause", { type: "person" })))).toEqual([403, "not_allowed"]);
    expect(code(await call("POST", "/events", trusted, { events: [event("a", 0)] }))).toEqual([403, "not_allowed"]);
    expect(code(await call("POST", "/events", trusted, { events: [{ ...event("b", 0), actor: self }] }))).toEqual([403, "not_allowed"]);
    expect(code(await call("PUT", "/repos", trusted, { repos: [{ key: REPO, firstCommit: "a".repeat(40) }] }))).toEqual([403, "not_allowed"]);
    expect((await call("GET", "/timer", kim.web)).json().running).toBeDefined();
    expect((await call("GET", "/timer", sam.web)).json()).toEqual({});
  });

  it("reads 35 days of its own person's time, and changes nothing", async () => {
    await save(sam, "old", entry(0, 30, { start: T0 - 30 * DAY, end: T0 - 30 * DAY + 30 * MIN, context: { key: "mine" } }));
    await save(kim, "kims", entry(0, 30, { context: { key: "secret" } }));
    const token = await add(sam);
    const from = NOW - 34 * DAY;
    const { time } = (await call("GET", `/worklog?from=${from}&to=${NOW}`, token)).json();
    expect(time).toMatchObject([{ label: "mine", toAccept: false }]);
    expect(code(await call("GET", `/worklog?from=${from}&to=${NOW}`, sam.device))).toEqual([403, "sign_in_needed"]);
    expect(code(await call("GET", `/worklog?from=${NOW - 36 * DAY}&to=${NOW}`, token))).toEqual([403, "sign_in_needed"]);
    expect((await call("GET", "/device", token)).json()).toMatchObject({ readDays: 35, agent: { id: "claude" } });
    expect((await call("GET", "/device", sam.device)).json()).toEqual({ readDays: 2 });
    for (const [method, url] of [["DELETE", "/entries/old"], ["GET", "/export"], ["GET", "/devices"], ["GET", "/me"], ["GET", "/catalog"]] as const) {
      expect((await call(method, url, token)).statusCode).toBeGreaterThanOrEqual(400);
    }
  });

  it("stops working by itself", () => {
    const { token } = store.createDevice("claude", sam.id, { id: "claude", forPerson: false, expiresAt: NOW });
    expect(store.callerForDevice(token, NOW - 1)?.agent?.id).toBe("claude");
    expect(store.callerForDevice(token, NOW)).toBeUndefined();
  });
});

describe("a device token", () => {
  it("adds time, but cannot change any", async () => {
    await save(sam, "one", entry(0, 30));
    const note = { id: "n", kind: "note", at: T0, timeZone: "UTC", actor: { type: "person" }, text: "hi" };
    expect((await call("POST", "/events", sam.device, { events: [event("a", 60)] })).statusCode).toBe(200);
    expect((await call("POST", "/marks", sam.device, { marks: [note] })).statusCode).toBe(200);
    const target = (await call("GET", `/review?${range()}`, sam.web)).json().notes[0].id;
    const { text: _, ...plain } = note;
    for (const [method, url, body] of [
      ["PUT", "/entries/one", entry(0, 10)],
      ["PUT", "/entries/two", entry(100, 110)],
      ["DELETE", "/entries/one", undefined],
      ["POST", "/entries/import", { entries: [{ id: "x", ...entry(100, 110) }] }],
      ["POST", "/entries/remove", { ids: ["one"] }],
      ["POST", "/entries/links", { entries: [{ id: "one" }] }],
      ["POST", "/marks", { marks: [{ ...plain, id: "r", kind: "remove", target }] }],
      ["POST", "/marks", { marks: [{ ...note, id: "e", kind: "edit", target }] }],
      ["GET", "/settings", undefined],
      ["GET", `/meetings?${range()}&timeZone=UTC`, undefined],
      ["PUT", "/me/calendar", { titles: true }],
    ] as const) {
      expect([url, ...code(await call(method, url, sam.device, body))]).toEqual([url, 403, "sign_in_needed"]);
    }
    expect((await entries(sam)).map(({ id }) => id)).toContain("one");
    expect((await call("GET", `/review?${range()}`, sam.web)).json().notes).toHaveLength(1);
  });

  it("reads today, and nothing from before that", async () => {
    for (const path of ["review", "sessions"]) {
      expect((await call("GET", `/${path}?${range(T0 - DAY)}`, sam.device)).statusCode).toBe(200);
      expect(code(await call("GET", `/${path}?${range(NOW - 2 * DAY - 1)}`, sam.device))).toEqual([403, "sign_in_needed"]);
      expect(code(await call("GET", `/${path}?${range(0, 2)}`, sam.device))).toEqual([403, "sign_in_needed"]);
      expect((await call("GET", `/${path}?${range(T0 - 30 * DAY)}`, sam.web)).statusCode).toBe(200);
      // How clients from before this check the address and the token.
      expect((await call("GET", `/${path}?from=0&to=1`, sam.device)).statusCode).toBe(200);
    }
    for (const path of ["/timer", "/timer-tasks"]) expect((await call("GET", path, sam.device)).statusCode).toBe(200);
  });
});

describe("changing what many entries are for", () => {
  it("moves them together, keeps the rest as it was, and can put it back", async () => {
    const [from, to] = [await add("/projects", { name: "From" }), await add("/projects", { name: "To" })];
    const task = await add("/tasks", { name: "Big one", projectId: to });
    const workTypeId = await add("/work-types", { name: "Design" });
    const ids = Array.from({ length: 50 }, (_, i) => `e${i}`);
    for (const [i, id] of ids.entries()) await save(zach, id, entry(i, i + 1, { projectId: from, workTypeId, automatic: i === 0 }));
    const before = await entries(zach);

    const link = (list: object[], who = zach) => call("POST", "/entries/links", who.web, { entries: list });
    expect((await link(ids.map((id) => ({ id, taskId: task })))).json()).toEqual({ changed: 50, skipped: [] });
    const after = await entries(zach);
    expect(after.every((item) => item.projectId === to && item.taskId === task && item.workTypeId === undefined)).toBe(true);
    // It is not a fix, but it is a decision.
    expect(after.some(({ corrected, automatic }) => corrected || automatic)).toBe(false);

    const back = before.map(({ id, projectId, workTypeId, automatic }) => ({ id, projectId, workTypeId, automatic: automatic ?? false }));
    expect((await link(back)).json().changed).toBe(50);
    expect(await entries(zach)).toEqual(before);

    // Someone else's time is not there for them.
    expect((await link([{ id: "e0" }], sam)).json()).toEqual({ changed: 0, skipped: [{ id: "e0", reason: "missing" }] });
    expect(code(await link([{ id: "e0", projectId: "nope" }]))).toEqual([404, "not_found"]);
    expect(await entries(zach)).toEqual(before);
  });

  it("leaves submitted weeks alone, both out of them and into them", async () => {
    const [strict, open] = [await add("/projects", { name: "Strict", needsReview: true }), await add("/projects", { name: "Open" })];
    await save(sam, "sent", entry(0, 10, { projectId: strict }));
    await save(sam, "free", entry(10, 20, { projectId: open }));
    await save(sam, "bin", entry(20, 30, { status: "deleted" }));
    await call("PUT", "/reviews/2026-01-05", sam.web, { start: MONDAY, end: MONDAY + 7 * DAY });
    const link = (id: string, projectId?: string) => call("POST", "/entries/links", sam.web, { entries: [{ id, ...(projectId && { projectId }) }] });
    expect((await link("sent", open)).json().skipped).toEqual([{ id: "sent", reason: "locked" }]);
    expect((await link("free", strict)).json().skipped).toEqual([{ id: "free", reason: "locked" }]);
    expect((await link("bin", open)).json().skipped).toEqual([{ id: "bin", reason: "missing" }]);
    expect((await link("free")).json().changed).toBe(1);
  });
});

describe("a project for members only", () => {
  let secret: string;
  let task: string;
  let client: string;
  beforeEach(async () => {
    client = await add("/clients", { name: "Quiet client" });
    secret = await add("/projects", { name: "Secret", clientId: client, repos: [REPO], membersOnly: true, memberIds: [sam.id] });
    task = await add("/tasks", { name: "Hidden task", projectId: secret, personId: sam.id });
  });

  it("shows its name, tasks, and client only to members and owners", async () => {
    for (const who of [zach, sam]) {
      const seen = await catalog(who);
      expect([names(seen.projects), names(seen.tasks), names(seen.clients)]).toEqual([["Secret"], ["Hidden task"], ["Quiet client"]]);
    }
    const other = await catalog(kim);
    expect([other.projects, other.tasks, other.clients]).toEqual([[], [], []]);
    // Kim shares no project with Sam. Owners are never hidden, since they decide on things.
    expect(names(other.people)).toEqual(["Kim", "Zach"]);
    expect(names((await catalog(sam)).people)).toEqual(["Sam", "Zach"]);

    const tasks = async (who: Who) => (await call("GET", "/timer-tasks", who.device)).json().tasks.length;
    expect([await tasks(zach), await tasks(sam), await tasks(kim)]).toEqual([1, 1, 0]);
    expect(JSON.stringify((await call("GET", "/export", kim.web)).json())).not.toMatch(/Secret|Hidden|Quiet/);

    await add("/projects", { name: "Lunch" });
    expect(names((await catalog(kim)).people)).toEqual(["Kim", "Sam", "Zach"]);
  });

  it("answers others as if it were not there", async () => {
    for (const reply of [
      await call("POST", "/tasks", kim.web, { name: "x", projectId: secret }),
      await call("PUT", `/tasks/${task}`, kim.web, { name: "x" }),
      await call("DELETE", `/tasks/${task}`, kim.web),
      await call("PUT", "/entries/k", kim.web, entry(0, 10, { projectId: secret })),
      await call("PUT", "/entries/k", kim.web, entry(0, 10, { taskId: task })),
    ]) expect(code(reply)).toEqual([404, "not_found"]);
    // A timer still counts, without the task.
    const start = { id: "s", kind: "start", at: T0, timeZone: "UTC", actor: { type: "person" }, context: { key: "x" }, taskId: task };
    expect((await call("POST", "/marks", kim.device, { marks: [start] })).json()).toEqual({ added: 1, duplicates: 0, unlinked: 1 });
  });

  it("gets recorded time only from its members", async () => {
    for (const who of [sam, kim]) await call("POST", "/events", who.device, { events: [event("a", 0), event("b", 10)] });
    const linked = async (who: Who) => {
      const { drafts, entries } = (await call("GET", `/review?${range()}`, who.web)).json();
      return [...drafts, ...entries].map(({ projectId }: { projectId?: string }) => projectId);
    };
    expect([await linked(sam), await linked(kim)]).toEqual([[secret], [undefined]]);

    // The same goes for time from before a repo was added.
    await save(kim, "k", entry(100, 110, { context: { key: "github.com/owner/new" } }));
    await save(sam, "s", entry(100, 110, { context: { key: "github.com/owner/new" } }));
    await call("PUT", `/projects/${secret}`, zach.web, { repos: [REPO, "github.com/owner/new"] });
    const projectOf = async (who: Who, id: string) => (await entries(who)).find((item) => item.id === id)?.projectId;
    expect([await projectOf(sam, "s"), await projectOf(kim, "k")]).toEqual([secret, undefined]);
  });

  it("gives tasks and plans only to people who can see it", async () => {
    expect(code(await call("PUT", `/tasks/${task}`, zach.web, { personId: kim.id }))).toEqual([409, "not_a_member"]);
    const plan = { personId: kim.id, projectId: secret, week: "2026-01-05", hours: 5 };
    expect(code(await call("PUT", "/plans", zach.web, plan))).toEqual([409, "not_a_member"]);
    expect((await call("PUT", `/projects/${secret}`, zach.web, { memberIds: [sam.id, kim.id] })).statusCode).toBe(200);
    expect((await call("PUT", "/plans", zach.web, plan)).statusCode).toBe(200);
    expect(names((await catalog(kim)).people)).toEqual(["Kim", "Sam", "Zach"]);
  });

  it("lets someone who left keep what their own time was for", async () => {
    await save(sam, "s", entry(0, 10, { taskId: task }));
    const other = await add("/tasks", { name: "Later task", projectId: secret });
    await call("PUT", `/projects/${secret}`, zach.web, { memberIds: [] });
    const seen = await catalog(sam);
    expect([names(seen.projects), names(seen.tasks), seen.projects[0].repos]).toEqual([["Secret"], ["Hidden task"], []]);
    await save(sam, "s", entry(0, 5, { taskId: task }));
    expect(code(await call("PUT", "/entries/t", sam.web, entry(20, 30, { taskId: other })))).toEqual([404, "not_found"]);
  });

  it("can only be changed by an owner", async () => {
    expect(code(await call("PUT", `/projects/${secret}`, sam.web, { memberIds: [kim.id] }))).toEqual([403, "not_allowed"]);
  });
});

describe("two-factor for everyone", () => {
  const settings = (who: Who, body: object) => call("PUT", "/settings", who.web, body);
  const turnOn = (who: Who) => {
    const secret = store.startAuthenticator(who.id)!;
    expect(store.confirmAuthenticator(who.id, codeAt(secret, Math.floor(NOW / 30_000)), NOW, "")).toHaveLength(10);
    // Confirming signs out every other browser.
    who.web = { cookie: `kavri_session=${store.signIn(who.id, NOW)}` };
  };

  it("can be required only by an owner who has it on", async () => {
    expect(code(await settings(sam, { requireTwoFactor: true }))).toEqual([403, "not_allowed"]);
    expect(code(await call("GET", "/settings", sam.web))).toEqual([403, "not_allowed"]);
    expect(code(await settings(zach, { requireTwoFactor: true }))).toEqual([409, "two_factor_first"]);
    turnOn(zach);
    expect((await settings(zach, { requireTwoFactor: true })).json()).toMatchObject({ currency: "USD", requireTwoFactor: true });
  });

  it("stops everything but setting it up, and leaves devices alone", async () => {
    turnOn(zach);
    await settings(zach, { requireTwoFactor: true });
    for (const url of ["/catalog", "/devices", "/export", `/review?${range()}`, "/me/two-factor/recovery-codes"]) {
      const method = url.startsWith("/me") ? "POST" : "GET";
      expect([url, ...code(await call(method, url, sam.web, method === "POST" ? { password: "x", code: "1" } : undefined))]).toEqual([url, 403, "two_factor_needed"]);
    }
    expect((await call("GET", "/auth", sam.web)).json().me).toMatchObject({ needsTwoFactor: true });
    expect((await call("GET", "/auth", zach.web)).json().me).toMatchObject({ needsTwoFactor: false });
    expect(code(await call("POST", "/me/two-factor/confirm", sam.web, { code: "000000" }))).toEqual([400, "wrong_code"]);
    expect((await call("GET", `/review?${range()}`, sam.device)).statusCode).toBe(200);
    turnOn(sam);
    expect((await call("GET", "/catalog", sam.web)).statusCode).toBe(200);
  });
});

describe("rates", () => {
  const rates = async (id: string, who = zach) => (await catalog(who)).projects.find((one: { id: string }) => one.id === id).rates;

  it("keep what earlier time was worth, and only owners see them", async () => {
    const id = await add("/projects", { name: "Paid", rate: { since: 0, cents: 10_000 } });
    await call("PUT", `/projects/${id}`, zach.web, { rate: { since: T0, cents: 12_000 } });
    await call("PUT", `/projects/${id}`, zach.web, { rate: { since: T0 + 5, cents: 15_000 } });
    expect(await rates(id)).toEqual([{ since: 0, cents: 10_000 }, { since: T0, cents: 12_000 }, { since: T0 + 5, cents: 15_000 }]);
    await call("PUT", `/projects/${id}`, zach.web, { rate: { since: T0, cents: 13_000 } });
    expect(await rates(id)).toEqual([{ since: 0, cents: 10_000 }, { since: T0, cents: 13_000 }]);
    expect(await rates(id, sam)).toEqual([]);
    expect(JSON.stringify((await call("GET", "/export", sam.web)).json())).not.toContain("13000");
    expect(code(await call("PUT", `/projects/${id}`, sam.web, { rate: { since: 0, cents: 1 } }))).toEqual([403, "not_allowed"]);
    expect((await call("PUT", `/projects/${id}`, zach.web, { rate: { since: 0, cents: -1 } })).statusCode).toBe(400);
    expect((await call("DELETE", `/projects/${id}`, zach.web)).statusCode).toBe(200);
  });

  it("come with work types that can be left out, and one currency", async () => {
    const id = await add("/work-types", { name: "Meetings", billable: false });
    await add("/work-types", { name: "Design" });
    expect((await catalog(zach)).workTypes).toMatchObject([{ name: "Design", billable: true }, { name: "Meetings", billable: false }]);
    await call("PUT", `/work-types/${id}`, zach.web, { billable: true });
    expect((await catalog(zach)).workTypes[1].billable).toBe(true);
    expect((await call("PUT", "/settings", zach.web, { currency: "euro" })).statusCode).toBe(400);
    await call("PUT", "/settings", zach.web, { currency: "EUR" });
    expect((await catalog(sam)).currency).toBe("EUR");
  });
});
