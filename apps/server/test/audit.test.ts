import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "../src/access.js";
import { buildApp } from "../src/app.js";
import { auditCsv, changesBetween, type AuditEvent } from "../src/audit.js";
import { migrations, Store } from "../src/store.js";

const T0 = Date.UTC(2026, 0, 7, 15);
const DAY = 86_400_000;
const PASSWORD = "correct horse battery";
const passwordHash = await hashPassword(PASSWORD);

let store: Store;
let app: FastifyInstance;
let now: number;
let owner: string;
let admin: string;
let sam: string;

beforeEach(async () => {
  now = T0;
  store = new Store(":memory:");
  app = await buildApp({ store, now: () => now });
  const make = (name: string, role: "owner" | "admin" | "user") => store.createUser({ name, email: `${name.toLowerCase()}@example.com`, role, passwordHash }, now)!.id;
  [owner, admin, sam] = [make("Zach", "owner"), make("Ada", "admin"), make("Sam", "user")];
});
afterEach(async () => {
  await app.close();
  store.close();
});

const as = (id: string) => ({ cookie: `kavri_session=${store.signIn(id, now)}` });
const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, headers: Record<string, string>, payload?: object) =>
  app.inject({ method, url: `/v1${url}`, headers: { host: "127.0.0.1:4170", ...headers }, ...(payload && { payload }) });
const events = async (query = "", id = admin): Promise<AuditEvent[]> => (await call("GET", `/audit?${query}`, as(id))).json().events;
const said = (list: readonly AuditEvent[]) => list.map(({ byName, action, about, detail }) => [byName, action, about, detail]);

describe("who may read it", () => {
  it("is for owners and admins who signed in, and no one can write it", async () => {
    for (const path of ["/audit", "/audit/export"]) {
      expect((await call("GET", path, as(sam))).json().error.code).toBe("not_allowed");
      expect((await call("GET", path, {})).statusCode).toBe(401);
      const { token } = store.createDevice("laptop", owner);
      expect((await call("GET", path, { authorization: `Bearer ${token}` })).json().error.code).toBe("sign_in_needed");
      for (const id of [owner, admin]) expect((await call("GET", path, as(id))).statusCode).toBe(200);
      for (const method of ["POST", "PUT", "DELETE"] as const) expect((await call(method, path, as(owner))).statusCode).toBe(404);
    }
  });
});

describe("what is noted", () => {
  it("has each change to clients, projects, work types, and tasks, with what was there before", async () => {
    const me = as(admin);
    const client = (await call("POST", "/clients", me, { name: "Acme", contact: "boss@acme.example" })).json().id;
    const project = (await call("POST", "/projects", me, { name: "Site", clientId: client, repos: ["github.com/a/b"], rate: { since: 0, cents: 8000 } })).json().id;
    await call("PUT", `/projects/${project}`, me, { name: "Shop", needsReview: true, membersOnly: true, memberIds: [sam], rate: { since: T0, cents: 9000 } });
    await call("PUT", `/projects/${project}`, me, { name: "Shop" });
    const task = (await call("POST", "/tasks", as(sam), { name: "Fix it", projectId: project })).json().id;
    // Moving a card is not worth a line.
    await call("PUT", `/tasks/${task}`, as(sam), { column: "doing" });
    await call("PUT", `/tasks/${task}`, as(sam), { personId: sam });
    expect((await call("DELETE", `/tasks/${task}`, as(sam))).statusCode).toBe(200);
    const list = (await events()).reverse();
    expect(said(list)).toEqual([
      ["Ada", "client_added", "Acme", ""],
      ["Ada", "project_added", "Site", ""],
      ["Ada", "project_changed", "Site", ""],
      ["Sam", "task_added", "SITE-1 Fix it", ""],
      ["Sam", "task_changed", "SITE-1 Fix it", ""],
      ["Sam", "task_deleted", "SITE-1 Fix it", ""],
    ]);
    expect(list[0]!.changes).toEqual([{ field: "contact" }]);
    expect(list[1]!.changes).toEqual([
      { field: "client", from: "", to: "Acme" }, { field: "repos", from: "", to: "github.com/a/b" }, { field: "rate", from: "", to: "80.00" },
    ]);
    expect(list[2]!.changes).toEqual([
      { field: "name", from: "Site", to: "Shop" }, { field: "needs review", from: "no", to: "yes" }, { field: "members only", from: "no", to: "yes" },
      { field: "members", from: "", to: "Sam" }, { field: "rate", from: "80.00", to: "80.00, 90.00 from 2026-01-07" },
    ]);
  });

  it("has sign-ins, failed ones, and changes to security and devices", async () => {
    const tryIn = (password: string, email = "sam@example.com") => call("POST", "/auth/sign-in", {}, { email, password });
    await tryIn("wrong");
    await tryIn("wrong", "nobody@example.com");
    const reply = await tryIn(PASSWORD);
    const me = { cookie: String(reply.headers["set-cookie"]).split(";")[0]! };
    await call("POST", "/me/password", me, { current: "wrong", password: "another long password" });
    await call("POST", "/me/password", me, { current: PASSWORD, password: "another long password" });
    await call("PUT", "/me", me, { name: "Samuel" });
    await call("PUT", "/me", me, { idleMinutes: 20 });
    const { device } = (await call("POST", "/devices", me, { name: "laptop" })).json();
    await call("PUT", `/devices/${device.id}`, me, { name: "desk" });
    await call("DELETE", `/devices/${device.id}`, me);
    await call("GET", "/export", me);
    await call("POST", "/auth/sign-out", me);
    expect(said((await events()).reverse())).toEqual([
      ["", "sign_in_failed", "Sam", "wrong password"],
      ["Sam", "signed_in", "Sam", "password"],
      ["", "sign_in_failed", "Sam", "wrong password while signed in"],
      ["Sam", "password_changed", "Sam", ""],
      ["Samuel", "name", "Samuel", "Sam"],
      ["Samuel", "device_added", "Samuel", "laptop"],
      ["Samuel", "device_renamed", "Samuel", "laptop to desk"],
      ["Samuel", "device_removed", "Samuel", "desk"],
      ["Samuel", "exported", "Samuel", ""],
      ["Samuel", "signed_out", "Samuel", ""],
    ]);
  });

  it("cannot be filled by guessing at a password", async () => {
    for (let i = 0; i < 14; i++) await call("POST", "/auth/sign-in", {}, { email: "sam@example.com", password: "wrong" });
    const failed = await events("area=account");
    expect(failed).toHaveLength(10);
    expect(failed[0]!.detail).toBe("wrong password, locked for 15 minutes");
  });

  it("has reviews, plans, and server settings, and never how much time there was", async () => {
    const project = store.work.addProject({ name: "Site", needsReview: true }, now);
    const start = Date.UTC(2026, 0, 5);
    store.putEntry(sam, { id: "e", status: "accepted", corrected: false, actor: { type: "person" }, context: { key: "secret-label" }, projectId: project, start: start + 3_600_000, end: start + 7_200_000, timeZone: "UTC" }, [], now);
    const week = { start, end: start + 7 * DAY };
    await call("PUT", "/reviews/2026-01-05", as(sam), week);
    await call("DELETE", "/reviews/2026-01-05", as(sam));
    await call("PUT", "/reviews/2026-01-05", as(sam), week);
    await call("POST", "/reviews/decide", as(admin), { personId: sam, projectId: project, week: "2026-01-05", status: "returned", submittedAt: now, note: "private words" });
    await call("PUT", "/plans", as(admin), { personId: sam, projectId: project, week: "2026-01-05", hours: 8 });
    await call("PUT", "/plans", as(admin), { personId: sam, projectId: project, week: "2026-01-05", hours: 8 });
    await call("PUT", `/people/${sam}/hours`, as(admin), { weeklyHours: 30 });
    await call("PUT", "/settings", as(owner), { currency: "EUR" });
    const list = (await events()).reverse();
    const site = "Site, week of 2026-01-05";
    expect(said(list)).toEqual([
      ["Sam", "submitted", "Sam", site], ["Sam", "taken_back", "Sam", site], ["Sam", "submitted", "Sam", site], ["Ada", "returned", "Sam", site],
      ["Ada", "planned", "Sam", site], ["Ada", "weekly_hours", "Sam", ""], ["Zach", "changed", "Server settings", ""],
    ]);
    expect(list.at(-1)!.changes).toEqual([{ field: "currency", from: "USD", to: "EUR" }]);
    expect(JSON.stringify(list)).not.toMatch(/secret-label|private words|@|3600000/);
  });

  it("notes nothing for a change that was refused, and changes nothing that could not be noted", async () => {
    expect((await call("PUT", "/projects/none", as(admin), { name: "x" })).statusCode).toBe(404);
    const project = store.work.addProject({ name: "Site", repos: ["a"] }, now);
    store.work.addTask(admin, { name: "t", projectId: project }, now);
    expect((await call("DELETE", `/projects/${project}`, as(admin))).statusCode).toBe(409);
    // Its repos are taken off first, which has to be undone with the rest.
    expect(store.work.projects()[0]!.repos).toEqual(["a"]);
    expect(await events()).toEqual([]);

    const add = store.audit.add.bind(store.audit);
    store.audit.add = () => {
      throw new Error("the disk is full");
    };
    expect((await call("PUT", `/projects/${project}`, as(admin), { name: "Shop" })).statusCode).toBe(500);
    expect((await call("DELETE", `/people/${sam}/two-factor`, as(admin))).statusCode).toBe(200);
    expect((await call("POST", "/people", as(owner), { name: "New", email: "new@example.com", role: "user" })).statusCode).toBe(500);
    store.audit.add = add;
    expect(store.work.projects()[0]!.name).toBe("Site");
    expect(store.userByEmail("new@example.com")).toBeUndefined();
  });
});

describe("finding and exporting", () => {
  const fill = () => {
    for (let i = 0; i < 5; i++) store.audit.add({ by: i % 2 ? owner : admin, area: i < 3 ? "work" : "server", action: "client_added", about: `Client ${i}` }, T0 + i * DAY);
  };
  const about = (list: AuditEvent[]) => list.map(({ about }) => about.slice(-1)).join("");

  it("filters, and goes back page by page", async () => {
    fill();
    expect(about(await events())).toBe("43210");
    expect(about(await events(`from=${T0 + DAY}&to=${T0 + 3 * DAY}`))).toBe("21");
    expect(about(await events(`person=${owner}`))).toBe("31");
    expect(about(await events("area=server"))).toBe("43");
    expect(about(await events("text=ada%20client%202"))).toBe("2");
    expect(about(await events("text=%25"))).toBe("");
    const first = (await call("GET", "/audit?limit=2", as(admin))).json();
    expect([about(first.events), first.more]).toEqual(["43", true]);
    const last = (await call("GET", `/audit?limit=3&before=${first.events[1].id}`, as(admin))).json();
    expect([about(last.events), last.more]).toEqual(["210", false]);
    expect((await call("GET", "/audit?area=nothing", as(admin))).statusCode).toBe(400);
    expect((await call("GET", "/audit?who=me", as(admin))).statusCode).toBe(400);
  });

  it("exports everything a filter leaves, and notes that it did", async () => {
    fill();
    for (let i = 0; i < 600; i++) store.audit.add({ by: owner, area: "tasks", action: "task_added", about: "=SUM(A1), \"x\"" }, now);
    const csv = await call("GET", "/audit/export?area=tasks", as(admin));
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.headers["content-disposition"]).toBe('attachment; filename="kavri-audit-2026-01-07.csv"');
    const lines = csv.body.split("\r\n");
    expect(lines).toHaveLength(601);
    expect(lines[0]).toBe("\ufeffID,Time (UTC),Who,Area,Action,About,Detail,Changes");
    expect(lines[1]).toBe('605,2026-01-07T15:00:00.000Z,Zach,tasks,task added,"\'=SUM(A1), ""x""",,');
    const json = (await call("GET", "/audit/export?format=json&area=server", as(admin))).json();
    // The first export is in the second one.
    expect(json.events.map(({ action, detail }: AuditEvent) => [action, detail])).toContainEqual(["audit_exported", "600 as CSV"]);
  });
});

it("says how a field changed, without words that can hold an email", () => {
  expect(changesBetween({ name: "a", contact: "x@y.z", archived: "no" }, { name: "b", contact: "", archived: "no" })).toEqual([{ field: "name", from: "a", to: "b" }, { field: "contact" }]);
  const event: AuditEvent = { id: 1, at: 0, byId: null, byName: "", via: "command", area: "work", action: "x", personId: null, about: "", detail: "", changes: [{ field: "a", from: "", to: "b" }, { field: "contact" }] };
  expect(auditCsv([event]).split("\r\n")[1]).toBe("1,1970-01-01T00:00:00.000Z,Command line,work,x,,,a: none → b; contact changed");
});

it("keeps what was noted before, and lets nobody change or delete a row", () => {
  const folder = mkdtempSync(join(tmpdir(), "kavri-audit-"));
  const path = join(folder, "kavri.sqlite");
  try {
    const old = new DatabaseSync(path);
    const before = migrations.findIndex((step) => step.includes("CREATE TABLE audit_log"));
    for (const step of migrations.slice(0, before)) old.exec(step);
    old.exec(`PRAGMA user_version = ${before};
      INSERT INTO people_changes (at, by_id, by_name, person_id, person_name, action, detail) VALUES (5, 'z', 'Zach', 's', 'Sam', 'added', 'user');`);
    old.close();
    const upgraded = new Store(path);
    expect(upgraded.audit.list({}, 10)).toEqual([
      { id: 1, at: 5, byId: "z", byName: "Zach", via: "web", area: "people", action: "added", personId: "s", about: "Sam", detail: "user", changes: [] },
    ]);
    expect(upgraded.peopleChanges("s")).toMatchObject([{ action: "added", personName: "Sam", detail: "user" }]);
    upgraded.close();
    const db = new DatabaseSync(path);
    expect(() => db.exec("UPDATE audit_log SET by_name = 'Someone'")).toThrow("cannot be changed");
    expect(() => db.exec("DELETE FROM audit_log")).toThrow("cannot be changed");
    db.close();
  } finally {
    rmSync(folder, { recursive: true });
  }
});
