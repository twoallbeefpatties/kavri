/** Records saved on this device that the server has not confirmed yet. */
export interface Queue<T> {
  /** The oldest records, up to the limit. */
  peek(limit: number): Promise<T[]>;
  remove(items: readonly T[]): Promise<void>;
  /** Keeps a record the server will not take, out of the way of the others. */
  setAside(item: T): Promise<void>;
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
 * Uploads the queue, oldest first. A record leaves it only once the server confirms it.
 * The server refuses a batch whole, so a refused batch is halved until the bad record is alone.
 */
export async function uploadQueue<T>(
  queue: Queue<T>,
  send: (items: readonly T[]) => Promise<SendResult>,
  batchSize = 100,
): Promise<UploadResult> {
  const totals = { saved: 0, refused: 0 };

  /** Returns a result only when uploading has to stop. */
  async function upload(items: readonly T[]): Promise<UploadResult | undefined> {
    const result = await send(items);
    switch (result.status) {
      case "saved":
        await queue.remove(items);
        totals.saved += items.length;
        return undefined;
      case "refused": {
        if (items.length === 1) {
          await queue.setAside(items[0]!);
          totals.refused += 1;
          return undefined;
        }
        const middle = Math.ceil(items.length / 2);
        return (await upload(items.slice(0, middle))) ?? (await upload(items.slice(middle)));
      }
      default:
        return { ...result, ...totals };
    }
  }

  for (;;) {
    const items = await queue.peek(batchSize);
    if (items.length === 0) return { status: "done", ...totals };
    const stopped = await upload(items);
    if (stopped) return stopped;
  }
}
