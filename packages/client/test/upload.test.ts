import { uploadQueue, type NewEvent, type NewMark } from "@kavri/core";
import type { FastifyInstance } from "fastify";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { buildApp } from "../../../apps/server/src/app.js";
import { Store } from "../../../apps/server/src/store.js";
import { checkConnection, currentTimer, DiskQueue, loadReview, sendEvents, sendMarks, sendRepos, type Connection } from "../src/index.js";

// These run against the real server, so a change to its API shows up here.

const T0 = Date.UTC(2026, 0, 5, 15);
let folder: string;
let store: Store;
let app: FastifyInstance;
let connection: Connection;
let queue: DiskQueue<NewEvent>;

const event = (id: string, minute: number, extra: Partial<NewEvent> = {}): NewEvent => ({
  id,
  at: T0 + minute * 60_000,
  timeZone: "America/Chicago",
  actor: { type: "person" },
  context: { key: "github.com/owner/repo", branch: "main" },
  ...extra,
});
const upload = (from = queue, to = connection) => uploadQueue(from, (events) => sendEvents(to, events));
const stored = () => store.eventsBetween(null, 0, T0 * 2).map((item) => item.id.split(":")[1]);

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "kavri-queue-"));
  queue = new DiskQueue<NewEvent>(folder);
  await queue.open();
  store = new Store(":memory:");
  app = await buildApp({ store, now: () => T0 + 3_600_000 });
  const url = await app.listen({ host: "127.0.0.1", port: 0 });
  connection = { url, token: store.createDevice("laptop").token };
});

afterEach(async () => {
  await app.close();
  store.close();
  await rm(folder, { recursive: true, force: true });
});

it("uploads what was saved before a restart, oldest first", async () => {
  await queue.add(event("b", 5));
  await queue.add(event("a", 0));
  const reopened = new DiskQueue<NewEvent>(folder);
  await reopened.open();
  expect((await reopened.peek(10)).map((item) => item.id)).toEqual(["a", "b"]);
  expect(await upload(reopened)).toEqual({ status: "done", saved: 2, refused: 0 });
  expect(stored()).toEqual(["a", "b"]);
  expect(await queue.counts()).toEqual({ waiting: 0, locked: 0, refused: 0 });
});

it("keeps everything while the server is down", async () => {
  await queue.add(event("a", 0));
  expect(await upload(queue, { ...connection, url: "http://127.0.0.1:1" })).toMatchObject({ status: "unavailable" });
  expect(await upload(queue, { ...connection, url: "not a url" })).toMatchObject({ status: "unavailable" });
  expect((await queue.counts()).waiting).toBe(1);
  expect((await upload()).saved).toBe(1);
});

it("keeps everything when the token is not accepted", async () => {
  await queue.add(event("a", 0));
  expect(await upload(queue, { ...connection, token: "wrong" })).toMatchObject({ status: "unauthorized" });
  expect((await queue.counts()).waiting).toBe(1);
});

it("counts events once when several windows upload together", async () => {
  for (let i = 0; i < 40; i++) await queue.add(event(`e${i}`, i));
  await Promise.all([upload(), upload(new DiskQueue<NewEvent>(folder)), upload(new DiskQueue<NewEvent>(folder))]);
  expect(stored()).toHaveLength(40);
  expect(await queue.counts()).toEqual({ waiting: 0, locked: 0, refused: 0 });
});

it("sets aside events the server refuses and damaged files, and can retry them", async () => {
  await queue.add(event("good1", 0));
  await queue.add(event("bad", 1, { timeZone: "Mars/Base" }));
  await queue.add(event("good2", 2));
  await writeFile(join(folder, "waiting", "0-broken.json"), "{");
  expect(await upload()).toEqual({ status: "done", saved: 2, refused: 1 });
  expect(stored()).toEqual(["good1", "good2"]);
  expect(await queue.counts()).toEqual({ waiting: 0, locked: 0, refused: 2 });
  expect(await queue.retryRefused()).toBe(2);
  expect((await readdir(join(folder, "waiting"))).length).toBe(2);
});

it("checks an address and token", async () => {
  expect(await checkConnection(connection)).toEqual({ status: "ok" });
  expect(await checkConnection({ ...connection, url: `${connection.url}/` })).toEqual({ status: "ok" });
  expect(await checkConnection({ ...connection, token: "wrong" })).toEqual({ status: "unauthorized" });
});

it("does not mistake another service for a saved upload, or follow it elsewhere", async () => {
  await queue.add(event("a", 0));
  const paths: string[] = [];
  const other: Server = createServer((request, response) => {
    paths.push(request.url ?? "");
    if (paths.length === 1) response.writeHead(200, { "content-type": "text/html" }).end("<h1>Sign in</h1>");
    else if (paths.length === 2) response.writeHead(400).end("{}");
    else response.writeHead(307, { location: "/elsewhere" }).end();
  });
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
    for (let i = 0; i < 3; i++) expect((await upload(queue, { ...connection, url })).status).toBe("unavailable");
    expect(paths).toEqual(["/v1/events", "/v1/events", "/v1/events"]);
    expect(await queue.counts()).toEqual({ waiting: 1, locked: 0, refused: 0 });
  } finally {
    await new Promise((resolve) => other.close(resolve));
  }
});

it("sends timers and notes, and sets aside ones the server refuses", async () => {
  const person = { type: "person" as const };
  const marks = new DiskQueue<NewMark>(join(folder, "marks"));
  await marks.open();
  await marks.add({ id: "s", kind: "start", at: T0, timeZone: "UTC", actor: person, context: { key: "app" } });
  await marks.add({ id: "bad", kind: "stop", at: T0 + 1, timeZone: "UTC", actor: person, text: "x" } as NewMark);
  expect(await uploadQueue(marks, (items) => sendMarks(connection, items))).toMatchObject({ saved: 1, refused: 1 });
  expect(await currentTimer(connection, person)).toMatchObject({ running: { start: T0, context: { key: "app" } } });
  expect(await currentTimer(connection, { type: "agent", id: "a&b" })).toEqual({});
  expect(await currentTimer({ ...connection, token: "wrong" }, person)).toEqual({ status: "unauthorized" });
});

it("loads a day, and says so when it cannot", async () => {
  await sendEvents(connection, [event("a", 0), event("b", 10)]);
  await sendMarks(connection, [
    { id: "s", kind: "start", at: T0 + 20 * 60_000, timeZone: "UTC", actor: { type: "person" }, context: { key: "Call" } },
  ]);
  const day = await loadReview(connection, T0 - 1, T0 + 3_600_000);
  expect(day).toMatchObject({ drafts: [{ start: T0, end: T0 + 600_000 }], running: [{ context: { key: "Call" } }] });
  expect(await loadReview({ ...connection, token: "wrong" }, 0, 1)).toEqual({ status: "unauthorized" });
  expect(await loadReview({ ...connection, url: "http://127.0.0.1:1" }, 0, 1)).toMatchObject({ status: "unavailable" });
});

it("tells of a repo even when a folder beside it has a name the server refuses", async () => {
  const { id } = store.createUser({ name: "Zach", email: "zach@example.com", role: "owner", passwordHash: "x" }, T0)!;
  const own = { ...connection, token: store.createDevice("desktop", id).token };
  const firstCommit = "a".repeat(40);
  expect(await sendRepos(own, [{ key: "local/app@2", firstCommit }, { key: "github.com/owner/repo", firstCommit }])).toBe(true);
  expect(store.repos.of(id)).toEqual([{ key: "github.com/owner/repo", firstCommit }]);
  expect(await sendRepos(own, [{ key: "local/app@2", firstCommit }])).toBe(true);
});

it("leaves out which timer a stop is for when the server is too old to know", async () => {
  const seen: object[] = [];
  const old: Server = createServer((request, response) => {
    let text = "";
    request.on("data", (part) => (text += part)).on("end", () => {
      const { marks } = JSON.parse(text);
      seen.push(marks);
      const known = marks.every((mark: object) => !("started" in mark));
      response.writeHead(known ? 200 : 400, { "content-type": "application/json" }).end(JSON.stringify(known ? { added: marks.length, duplicates: 0 } : { error: { code: "invalid_request", message: "no" } }));
    });
  });
  await new Promise<void>((resolve) => old.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(old.address() as AddressInfo).port}`;
    const stop: NewMark = { id: "s", kind: "stop", at: T0, timeZone: "UTC", actor: { type: "person" }, started: T0 - 1 };
    expect(await sendMarks({ ...connection, url }, [stop])).toEqual({ status: "saved" });
    expect(seen).toHaveLength(2);
  } finally {
    await new Promise((resolve) => old.close(resolve));
  }
});
