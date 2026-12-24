import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { Store } from "../src/store.js";

const MIN = 60_000;
const T0 = Date.UTC(2026, 0, 5, 15);

let store: Store;
let app: FastifyInstance;
let token: string;
let deviceId: string;

beforeEach(async () => {
  store = new Store(":memory:");
  app = await buildApp({ store, now: () => T0 + 300 * MIN });
  const created = store.createDevice("laptop");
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

describe("access", () => {
  it("needs a valid token on every v1 endpoint", async () => {
    for (const authorization of [undefined, "Bearer wrong", `Basic ${token}`, "Bearer "]) {
      const headers = authorization ? { authorization } : {};
      const get = await app.inject({ url: `/v1/sessions?from=0&to=1`, headers });
      const post = await app.inject({ method: "POST", url: "/v1/events", headers, payload: { events: [event("a", 0)] } });
      expect([get.statusCode, post.statusCode]).toEqual([401, 401]);
    }
    expect(store.eventsBetween(0, T0 * 2)).toEqual([]);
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
    const other = store.createDevice("desktop").token;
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
    expect(store.eventsBetween(0, T0 * 2)).toEqual([]);
  });

  it("refuses backwards and very long ranges", async () => {
    expect((await read(10, 5)).json().error.code).toBe("invalid_range");
    expect((await read(0, 100 * 24 * 60)).json().error.code).toBe("range_too_long");
  });
});

it("describes itself", async () => {
  const spec = (await app.inject("/openapi.json")).json();
  expect(Object.keys(spec.paths)).toEqual(expect.arrayContaining(["/health", "/v1/events", "/v1/sessions"]));
  expect(spec.paths["/v1/events"].post.security).toEqual([{ deviceToken: [] }]);
});

it("keeps data after a restart and never writes the token to disk", () => {
  const folder = mkdtempSync(join(tmpdir(), "tymora-"));
  try {
    const path = join(folder, "test.sqlite");
    const first = new Store(path);
    const created = first.createDevice("laptop");
    first.close();
    expect(readFileSync(path).includes(created.token)).toBe(false);

    const second = new Store(path);
    expect(second.deviceIdForToken(created.token)).toBe(created.device.id);
    second.close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
