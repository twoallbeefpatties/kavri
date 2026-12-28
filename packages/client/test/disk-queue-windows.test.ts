import type { NewEvent } from "@kavri/core";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DiskQueue } from "../src/disk-queue.js";

/** What Windows does while another window has a file: refuse, a few times or for as long as it is there. */
const refuse = vi.hoisted(() => ({ times: 0, whileThere: false }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    rename: async (from: string, to: string) => {
      if (refuse.times-- > 0 || (refuse.whileThere && existsSync(to))) throw Object.assign(new Error("in use"), { code: "EPERM" });
      return real.rename(from, to);
    },
  };
});

let folder: string;
let queue: DiskQueue<NewEvent>;
beforeEach(async () => {
  Object.assign(refuse, { times: 0, whileThere: false });
  folder = await mkdtemp(join(tmpdir(), "kavri-queue-"));
  queue = new DiskQueue<NewEvent>(folder);
  await queue.open();
});
afterEach(() => rm(folder, { recursive: true, force: true }));
const event: NewEvent = { id: "a", at: 1, timeZone: "UTC", actor: { type: "person" }, context: { key: "app" } };

it("tries again when a file is in use for a moment", async () => {
  refuse.times = 3;
  await queue.add(event);
  expect(await queue.peek(10)).toEqual([event]);
});

it("is content when another window wrote the same record", async () => {
  await queue.add(event);
  refuse.whileThere = true;
  await queue.add(event);
  expect(await queue.peek(10)).toEqual([event]);
  expect(await readdir(join(folder, "waiting"))).toHaveLength(1);
});

it("says so when a record really cannot be saved", async () => {
  refuse.times = 1000;
  await expect(queue.add(event)).rejects.toThrow("in use");
  expect(await readdir(join(folder, "waiting"))).toEqual([]);
});
