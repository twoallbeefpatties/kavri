import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { Store } from "../src/store.js";

const NOW = Date.UTC(2026, 0, 5, 15);
const A = "a".repeat(40);
const B = "b".repeat(40);
const HUB = "github.com/zach/app";

interface Who {
  id: string;
  device: Record<string, string>;
  web: Record<string, string>;
}
let store: Store;
let app: FastifyInstance;
let zach: Who;
let sam: Who;

beforeEach(async () => {
  store = new Store(":memory:");
  app = await buildApp({ store, now: () => NOW });
  const add = (name: string, role: "owner" | "user"): Who => {
    const { id } = store.createUser({ name, email: `${name}@example.com`, role, passwordHash: "x" }, NOW)!;
    return {
      id,
      device: { authorization: `Bearer ${store.createDevice("laptop", id).token}` },
      web: { cookie: `kavri_session=${store.signIn(id, NOW)}` },
    };
  };
  [zach, sam] = [add("zach", "owner"), add("sam", "user")];
});
afterEach(async () => {
  await app.close();
  store.close();
});

const call = async (method: "GET" | "POST" | "PUT", url: string, headers: object, payload?: object) => {
  const reply = await app.inject({ method, url: `/v1${url}`, headers: { ...headers }, ...(payload && { payload }) });
  return { status: reply.statusCode, body: reply.json() };
};
const tell = (who: Who, key: string, firstCommit: string) => call("PUT", "/repos", who.device, { repos: [{ key, firstCommit }] });
const matches = async (who: Who) => (await call("GET", "/repo-matches", who.web)).body.matches;
const project = async (name: string, repos: string[]) => (await call("POST", "/projects", zach.web, { name, repos })).body.id;

it("suggests one project for one repo under two names, and nothing once they are in it", async () => {
  await tell(zach, "local/app", A);
  expect(await matches(zach)).toEqual([]);
  await tell(zach, HUB, A);
  await tell(zach, HUB, A);
  await tell(zach, "local/other", B);
  expect(await matches(zach)).toEqual([{ repos: [HUB, "local/app"], projectId: null }]);
  const id = await project("App", [HUB]);
  expect(await matches(zach)).toEqual([{ repos: ["local/app"], projectId: id }]);
  await call("PUT", `/projects/${id}`, zach.web, { repos: [HUB, "local/app"] });
  expect(await matches(zach)).toEqual([]);
});

it("matches a person's folder with a project someone else set up, without showing anyone else's names", async () => {
  await tell(zach, HUB, A);
  await tell(zach, "local/secret", A);
  await tell(sam, "local/mine", A);
  expect(await matches(sam)).toEqual([]);
  const id = await project("App", [HUB]);
  expect(await matches(sam)).toEqual([{ repos: ["local/mine"], projectId: id }]);
  expect(await matches(zach)).toEqual([{ repos: ["local/secret"], projectId: id }]);
});

it("does not match through another person's folder name", async () => {
  await tell(zach, "local/app", A);
  await tell(sam, "local/mine", A);
  await project("App", ["local/app"]);
  expect(await matches(sam)).toEqual([]);
});

it("leaves out a folder name used for several repos, archived projects, and repos split over projects", async () => {
  await tell(zach, HUB, A);
  await tell(zach, "local/app", A);
  await tell(zach, "local/app", B);
  expect(await matches(zach)).toEqual([]);
  await tell(zach, "local/copy", A);
  const id = await project("App", [HUB]);
  await call("PUT", `/projects/${id}`, zach.web, { archived: true });
  expect(await matches(zach)).toEqual([]);
  await call("PUT", `/projects/${id}`, zach.web, { archived: false });
  expect(await matches(zach)).toHaveLength(1);
  await tell(zach, "github.com/sam/app", A);
  await project("Fork", ["github.com/sam/app"]);
  expect(await matches(zach)).toEqual([]);
});

it("remembers what one person keeps apart, for that person only", async () => {
  for (const who of [zach, sam]) for (const key of [HUB, "local/app"]) await tell(who, key, A);
  expect((await call("POST", "/repo-matches/keep-apart", zach.web, { repos: [HUB, "local/app"] })).status).toBe(200);
  await tell(zach, "local/app", A);
  expect(await matches(zach)).toEqual([]);
  expect(await matches(sam)).toHaveLength(1);
});

it("refuses addresses, short IDs, and unknown fields, and keeps matches from devices", async () => {
  for (const repo of [
    { key: "https://user:pass@github.com/a/b", firstCommit: A },
    { key: "app", firstCommit: "abc1234" },
    { key: "app", firstCommit: A, path: "/home" },
  ]) {
    expect((await call("PUT", "/repos", zach.device, { repos: [repo] })).status).toBe(400);
  }
  expect((await call("GET", "/repo-matches", zach.device)).status).toBe(403);
  expect((await call("PUT", "/repos", {}, { repos: [{ key: "app", firstCommit: A }] })).status).toBe(401);
});

it("forgets a repo's name once all its time was deleted for good", async () => {
  const event = (id: string, key: string, minute: number) => ({ id, at: NOW - minute * 60_000, timeZone: "UTC", actor: { type: "person" }, context: { key } });
  await call("POST", "/events", zach.device, { events: [event("1", "local/gone", 300), event("2", HUB, 60)] });
  await call("POST", "/events", sam.device, { events: [event("1", "local/gone", 300)] });
  for (const who of [zach, sam]) await tell(who, "local/gone", A);
  await tell(zach, HUB, B);
  const range = { from: NOW - 310 * 60_000, to: NOW - 290 * 60_000 };
  await call("POST", "/erase", zach.web, { ...range, preview: true });
  expect(store.repos.of(zach.id)).toHaveLength(2);
  expect((await call("POST", "/erase", zach.web, { ...range, preview: false })).body.activity).toBe(1);
  expect(store.repos.of(zach.id)).toEqual([{ key: HUB, firstCommit: B }]);
  expect(store.repos.of(sam.id)).toHaveLength(1);
  expect((await call("GET", "/export", zach.web)).body.repos).toEqual([{ key: HUB, firstCommit: B }]);
});
