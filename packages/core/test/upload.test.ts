import { describe, expect, it } from "vitest";
import { uploadQueue, type Queue, type NewEvent, type SendResult } from "../src/index.js";

const event = (id: string): NewEvent => ({
  id,
  at: 0,
  timeZone: "UTC",
  actor: { type: "person" },
  context: { key: "app" },
});

function memoryQueue(ids: string[]) {
  let waiting = ids.map(event);
  const aside: string[] = [];
  const queue: Queue<NewEvent> = {
    peek: async (limit) => waiting.slice(0, limit),
    remove: async (events) => {
      waiting = waiting.filter((e) => !events.some((sent) => sent.id === e.id));
    },
    setAside: async (bad) => {
      aside.push(bad.id);
      waiting = waiting.filter((e) => e.id !== bad.id);
    },
  };
  return { queue, aside, left: () => waiting.map((e) => e.id) };
}

describe("uploadQueue", () => {
  it("sends everything in batches, oldest first", async () => {
    const { queue, left } = memoryQueue(["a", "b", "c", "d", "e"]);
    const batches: string[] = [];
    const result = await uploadQueue(
      queue,
      async (events) => {
        batches.push(events.map((e) => e.id).join(""));
        return { status: "saved" };
      },
      2,
    );
    expect(batches).toEqual(["ab", "cd", "e"]);
    expect(result).toEqual({ status: "done", saved: 5, refused: 0 });
    expect(left()).toEqual([]);
  });

  it("sets aside only the bad events", async () => {
    const { queue, aside, left } = memoryQueue(["a", "bad1", "b", "c", "bad2", "d", "e"]);
    const received: string[] = [];
    const result = await uploadQueue(queue, async (events): Promise<SendResult> => {
      if (events.some((e) => e.id.startsWith("bad"))) return { status: "refused", message: "no" };
      received.push(...events.map((e) => e.id));
      return { status: "saved" };
    });
    expect(result).toEqual({ status: "done", saved: 5, refused: 2 });
    expect(received).toEqual(["a", "b", "c", "d", "e"]);
    expect(aside).toEqual(["bad1", "bad2"]);
    expect(left()).toEqual([]);
  });

  it.each<SendResult>([{ status: "unauthorized" }, { status: "unavailable", message: "offline" }])(
    "stops and keeps what was not confirmed: $status",
    async (failure) => {
      const { queue, aside, left } = memoryQueue(["a", "b", "c"]);
      let calls = 0;
      const result = await uploadQueue(queue, async () => (calls++ === 0 ? { status: "saved" } : failure), 1);
      expect(result).toEqual({ ...failure, saved: 1, refused: 0 });
      expect(calls).toBe(2);
      expect(left()).toEqual(["b", "c"]);
      expect(aside).toEqual([]);
    },
  );
});
