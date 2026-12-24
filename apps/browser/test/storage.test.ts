import type { NewEvent } from "@kavri/core";
import { describe, expect, it } from "vitest";
import { Storage, type Area } from "../src/storage.js";

/** Copies on the way in and out, like the browser does, and takes a moment. */
function area(): Area & { items: Record<string, unknown> } {
  const items: Record<string, unknown> = {};
  const wait = () => new Promise((done) => setTimeout(done, 1));
  return {
    items,
    get: async () => (await wait(), structuredClone(items)),
    set: async (change) => (await wait(), void Object.assign(items, structuredClone(change))),
    remove: async (keys) => (await wait(), keys.forEach((key) => delete items[key])),
  };
}
const event = (id: string): NewEvent => ({ id, at: 1, timeZone: "UTC", actor: { type: "person" }, context: { key: "a" } });

describe("storage", () => {
  it("loses nothing when records are added while others are uploaded", async () => {
    const storage = new Storage(area());
    const add = (id: string) => storage.change(({ events }) => ({ events: [...events, event(id)] }));
    await add("a");
    const queue = storage.queue("events");
    const sent = await queue.peek(100);
    await Promise.all([add("b"), queue.remove(sent), add("c")]);
    expect((await storage.read()).events.map(({ id }) => id)).toEqual(["b", "c"]);
  });

  it("goes on after a change that failed", async () => {
    const storage = new Storage(area());
    await expect(storage.change(() => Promise.reject(new Error("full")))).rejects.toThrow("full");
    await storage.change(() => ({ refused: 2 }));
    expect((await storage.read()).refused).toBe(2);
  });

  it("puts a refused record out of the way of the others", async () => {
    const storage = new Storage(area());
    await storage.change(() => ({ events: [event("a"), event("b")] }));
    await storage.queue("events").setAside(event("a"));
    const { events, refused } = await storage.read();
    expect([events.map(({ id }) => id), refused]).toEqual([["b"], 1]);
  });

  it("forgets the token when it is taken out", async () => {
    const kept = area();
    const storage = new Storage(kept);
    await storage.change(() => ({ server: { url: "https://kavri.example.com", token: "secret" } }));
    await storage.change(() => ({ server: undefined }));
    expect(JSON.stringify(kept.items)).not.toContain("secret");
  });
});
