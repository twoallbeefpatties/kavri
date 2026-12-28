import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { Store } from "../src/store.js";
import { Updates } from "../src/updates.js";

const NOW = Date.UTC(2026, 0, 5, 12);
const HOUR = 3_600_000;
const release = (version: string, assets = [`kavri-vscode-${version}.vsix`]) => ({
  code: 200,
  body: { tag_name: `v${version}`, html_url: "https://evil.example", assets: assets.map((name) => ({ name })) },
});

let store: Store;
let app: FastifyInstance;
let asked: number;
let answer: { code: number; body: any };
let now: number;
const build = (version: string) => buildApp({ store, now: () => now, version, askLatest: async () => (asked++, answer) });

beforeEach(async () => {
  store = new Store(":memory:");
  asked = 0;
  now = NOW;
  answer = release("0.3.0");
  app = await build("0.2.0");
});
afterEach(async () => {
  await app.close();
  store.close();
});

function person(role: "owner" | "admin" | "user") {
  const user = store.createUser({ name: role, email: `${role}@example.com`, role, passwordHash: "x" }, NOW)!;
  const headers = { cookie: `kavri_session=${store.signIn(user.id, NOW)}`, "sec-fetch-site": "same-origin" };
  const get = (url: string) => app.inject({ url, headers });
  return { user, get, look: (lookForUpdates: boolean) => app.inject({ method: "PUT", url: "/v1/settings", headers, payload: { lookForUpdates } }) };
}

describe("updates", () => {
  it("asks nobody until an owner turns it on, then once a day", async () => {
    const owner = person("owner");
    expect((await owner.get("/v1/updates")).json()).toEqual({ release: "0.2.0", newer: null, failed: false });
    expect(asked).toBe(0);
    expect((await owner.look(true)).json()).toMatchObject({ lookForUpdates: true });
    const newer = { release: "0.3.0", url: "https://github.com/twoallbeefpatties/kavri/releases/tag/v0.3.0" };
    for (let i = 0; i < 3; i++) expect((await owner.get("/v1/updates")).json()).toEqual({ release: "0.2.0", newer, failed: false });
    expect(asked).toBe(1);
    now += 24 * HOUR;
    await owner.get("/v1/updates");
    expect(asked).toBe(2);
    await owner.look(false);
    expect((await owner.get("/v1/updates")).json().newer).toBeNull();
  });

  it("tells nobody its release before they sign in", async () => {
    for (const url of ["/openapi.json", "/health", "/v1/auth", "/v1/review", "/nowhere"]) {
      const { body, headers } = await app.inject(url);
      expect([url, (body + JSON.stringify(headers)).includes("0.2.0")]).toEqual([url, false]);
    }
  });

  it("is only for owners, and never for devices", async () => {
    const owner = person("owner");
    for (const role of ["admin", "user"] as const) expect((await person(role).get("/v1/updates")).statusCode).toBe(403);
    const { token } = store.createDevice("laptop", owner.user.id);
    expect((await app.inject({ url: "/v1/updates", headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(403);
  });

  it("tells devices which release the server is, and strangers nothing", async () => {
    const { token } = store.createDevice("laptop", person("owner").user.id);
    const ask = (key: string) => app.inject({ url: "/v1/device", headers: { authorization: `Bearer ${key}` } });
    expect((await ask(token)).headers["kavri-release"]).toBe("0.2.0");
    expect((await ask("wrong")).headers["kavri-release"]).toBeUndefined();
    expect((await app.inject("/health")).headers["kavri-release"]).toBeUndefined();
  });

  it.each([
    ["the same release", release("0.2.0")],
    ["an older one", release("0.1.1")],
    ["one whose files are not there yet", release("0.3.0", ["kavri-linux-x64"])],
    ["a tag that is not a version", { code: 200, body: { tag_name: "v9/../../evil", assets: [] } }],
  ])("says nothing about %s", async (_, found) => {
    expect(await new Updates("0.2.0", async () => found).status(true, NOW)).toEqual({ release: "0.2.0", newer: null, failed: false });
  });

  it("tries again after an hour when GitHub does not answer", async () => {
    let tries = 0;
    const updates = new Updates("0.2.0", async () => (tries++, { code: 403, body: {} }));
    for (const minutes of [0, 1, 59]) expect((await updates.status(true, NOW + minutes * 60_000)).failed).toBe(true);
    expect(tries).toBe(1);
    await updates.status(true, NOW + HOUR);
    expect(tries).toBe(2);
  });

  it("never looks from a copy built from source", async () => {
    const updates = new Updates("0.0.1", async () => (asked++, answer));
    expect(await updates.status(true, NOW)).toEqual({ release: null, newer: null, failed: false });
    expect(asked).toBe(0);
  });
});
