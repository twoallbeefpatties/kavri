import { uploadQueue, type NewEvent } from "@tymora/core";
import type { FastifyInstance } from "fastify";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { buildApp } from "../../server/src/app.js";
import { Store } from "../../server/src/store.js";
import { DiskQueue } from "../src/disk-queue.js";
import { checkConnection, sendEvents, type Connection } from "../src/server.js";

// These run against the real server, so a change to its API shows up here.

const T0 = Date.UTC(2026, 0, 5, 15);
let folder: string;
let store: Store;
let app: FastifyInstance;
let connection: Connection;
let queue: DiskQueue;

const event = (id: string, minute: number, extra: Partial<NewEvent> = {}): NewEvent => ({
  id,
  at: T0 + minute * 60_000,
  timeZone: "America/Chicago",
  actor: { type: "person" },
  context: { key: "github.com/owner/repo", branch: "main" },
  ...extra,
});
const upload = (from = queue, to = connection) => uploadQueue(from, (events) => sendEvents(to, events));
const stored = () => store.eventsBetween(0, T0 * 2).map((item) => item.id.split(":")[1]);

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "tymora-queue-"));
  queue = new DiskQueue(folder);
  await queue.open();
  store = new Store(":memory:");
  app = await buildApp({ store });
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
  const reopened = new DiskQueue(folder);
  await reopened.open();
  expect((await reopened.peek(10)).map((item) => item.id)).toEqual(["a", "b"]);
  expect(await upload(reopened)).toEqual({ status: "done", saved: 2, refused: 0 });
  expect(stored()).toEqual(["a", "b"]);
  expect(await queue.counts()).toEqual({ waiting: 0, refused: 0 });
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
  await Promise.all([upload(), upload(new DiskQueue(folder)), upload(new DiskQueue(folder))]);
  expect(stored()).toHaveLength(40);
  expect(await queue.counts()).toEqual({ waiting: 0, refused: 0 });
});

it("sets aside events the server refuses and damaged files, and can retry them", async () => {
  await queue.add(event("good1", 0));
  await queue.add(event("bad", 1, { timeZone: "Mars/Base" }));
  await queue.add(event("good2", 2));
  await writeFile(join(folder, "waiting", "0-broken.json"), "{");
  expect(await upload()).toEqual({ status: "done", saved: 2, refused: 1 });
  expect(stored()).toEqual(["good1", "good2"]);
  expect(await queue.counts()).toEqual({ waiting: 0, refused: 2 });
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
    expect(await queue.counts()).toEqual({ waiting: 1, refused: 0 });
  } finally {
    await new Promise((resolve) => other.close(resolve));
  }
});
