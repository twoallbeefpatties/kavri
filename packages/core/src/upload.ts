import type { NewEvent } from "./types.js";

/** Events saved on this device that the server has not confirmed yet. */
export interface EventQueue {
  /** The oldest events, up to the limit. */
  peek(limit: number): Promise<NewEvent[]>;
  remove(events: readonly NewEvent[]): Promise<void>;
  /** Keeps an event the server will not take, out of the way of the others. */
  setAside(event: NewEvent): Promise<void>;
}

export type SendResult =
  | { status: "saved" }
  /** The server read the request and will never accept it as it is. */
  | { status: "refused"; message: string }
  /** The token is missing, wrong, or revoked. */
  | { status: "unauthorized" }
  /** Anything that may work later, such as no connection. */
  | { status: "unavailable"; message: string };

export interface UploadResult {
  /** Why uploading stopped. "done" means the queue is empty. */
  status: "done" | "unauthorized" | "unavailable";
  message?: string;
  saved: number;
  refused: number;
}

/**
 * Uploads the queue, oldest first. An event leaves it only once the server confirms it.
 * The server refuses a batch whole, so a refused batch is halved until the bad event is alone.
 */
export async function uploadQueue(
  queue: EventQueue,
  send: (events: readonly NewEvent[]) => Promise<SendResult>,
  batchSize = 100,
): Promise<UploadResult> {
  const totals = { saved: 0, refused: 0 };

  /** Returns a result only when uploading has to stop. */
  async function upload(events: readonly NewEvent[]): Promise<UploadResult | undefined> {
    const result = await send(events);
    switch (result.status) {
      case "saved":
        await queue.remove(events);
        totals.saved += events.length;
        return undefined;
      case "refused": {
        if (events.length === 1) {
          await queue.setAside(events[0]!);
          totals.refused += 1;
          return undefined;
        }
        const middle = Math.ceil(events.length / 2);
        return (await upload(events.slice(0, middle))) ?? (await upload(events.slice(middle)));
      }
      default:
        return { ...result, ...totals };
    }
  }

  for (;;) {
    const events = await queue.peek(batchSize);
    if (events.length === 0) return { status: "done", ...totals };
    const stopped = await upload(events);
    if (stopped) return stopped;
  }
}
