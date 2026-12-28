import type { NewEvent } from "@kavri/core";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { DiskQueue, type KeyStore } from "../src/index.js";

let folder: string;
beforeEach(async () => void (folder = await mkdtemp(join(tmpdir(), "kavri-queue-"))));
afterEach(() => rm(folder, { recursive: true, force: true }));

const event = (id: string, at = 1): NewEvent => ({ id, at, timeZone: "UTC", actor: { type: "person" }, context: { key: "client-x" } });
const keychain = () => {
  const kept = new Map<string, string>();
  const state = { locked: false };
  const store: KeyStore = { read: async (id) => (state.locked ? undefined : kept.get(id)), write: async (id, secret) => void kept.set(id, secret) };
  return { store, state };
};
const open = async (keys?: KeyStore) => {
  const queue = new DiskQueue<NewEvent>(folder);
  await queue.open();
  if (keys) await queue.protect(keys);
  return queue;
};
const files = async () => {
  const names = (await readdir(folder, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  return (await Promise.all(names.map(({ parentPath, name }) => readFile(join(parentPath, name), "utf8")))).join("");
};
const ids = async (queue: DiskQueue<NewEvent>) => (await queue.peek(100)).map(({ id }) => id);

it("encrypts records, also those that waited before, and gives them back in order", async () => {
  await (await open()).add(event("a", 1));
  expect(await files()).toContain("client-x");
  const { store } = keychain();
  const queue = await open(store);
  await queue.add(event("b", 2));
  expect(await files()).not.toContain("client-x");
  expect(await ids(queue)).toEqual(["a", "b"]);
  await queue.setAside(event("a", 1));
  expect(await queue.counts()).toEqual({ waiting: 1, locked: 0, refused: 1 });
  await queue.retryRefused();
  await queue.remove([event("a", 1), event("b", 2)]);
  expect(await queue.counts()).toEqual({ waiting: 0, locked: 0, refused: 0 });
});

it("saves while the keychain is locked, and loses nothing", async () => {
  const { store, state } = keychain();
  await open(store);
  state.locked = true;
  const queue = new DiskQueue<NewEvent>(folder);
  queue.useKeys(store);
  await queue.add(event("a"));
  expect(await files()).not.toContain("client-x");
  expect([await ids(queue), await queue.counts()]).toEqual([[], { waiting: 0, locked: 1, refused: 0 }]);
  state.locked = false;
  expect(await ids(queue)).toEqual(["a"]);
});

it("leaves alone what another computer encrypted in the same folder", async () => {
  const [laptop, desktop] = [keychain().store, keychain().store];
  const first = await open(laptop);
  await first.add(event("a"));
  const second = await open(desktop);
  await second.add(event("b"));
  expect(await ids(second)).toEqual(["b"]);
  expect((await second.counts()).locked).toBe(1);
  expect(await ids(await open(laptop))).toEqual(["a"]);
});

it("changes nothing if the keys cannot be kept", async () => {
  const queue = await open();
  await expect(queue.protect({ read: async () => undefined, write: async () => {} })).rejects.toThrow("could not be kept");
  await queue.add(event("a"));
  expect(await ids(queue)).toEqual(["a"]);
});

it("sets a changed record aside", async () => {
  const queue = await open(keychain().store);
  await queue.add(event("a"));
  const name = (await readdir(join(folder, "waiting")))[0]!;
  const text = await readFile(join(folder, "waiting", name), "utf8");
  await writeFile(join(folder, "waiting", name), `${text.slice(0, -4)}AAAA`);
  expect(await ids(queue)).toEqual([]);
  expect(await queue.counts()).toEqual({ waiting: 0, locked: 0, refused: 1 });
});

it("saves without a damaged key, and makes a new one", async () => {
  const { store } = keychain();
  await (await open(store)).add(event("a", 1));
  await writeFile(join(folder, "queue-key.json"), "");
  await (await open()).add(event("b", 2));
  const queue = await open(store);
  await queue.add(event("c", 3));
  expect(await files()).not.toContain("client-x");
  expect(await ids(queue)).toEqual(["a", "b", "c"]);
});

it("can be encrypted by several windows at once", async () => {
  const plain = await open();
  for (let i = 0; i < 40; i++) await plain.add(event(`e${i}`, i));
  const { store } = keychain();
  const queues = await Promise.all([open(store), open(store), open(store)]);
  expect(new Set(await ids(queues[0]!)).size).toBe(40);
  expect(await files()).not.toContain("client-x");
});
