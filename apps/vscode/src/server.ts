import type { NewEvent, SendResult } from "@tymora/core";

const TIMEOUT_MS = 15_000;
/** Errors about the events themselves. Any other failure may be temporary, so it is retried. */
const REFUSED = new Set(["invalid_request", "invalid_time_zone", "invalid_actor"]);

export interface Connection {
  url: string;
  token: string;
}

export async function sendEvents(connection: Connection, events: readonly NewEvent[]): Promise<SendResult> {
  const reply = await request(connection, "v1/events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ events }),
  });
  if ("status" in reply) return reply;

  const { code, body } = reply;
  // Check the counts, so a login page or another service cannot pass for a saved upload.
  if (code === 200 && body?.added + body?.duplicates === events.length) return { status: "saved" };
  if (code === 400 && REFUSED.has(body?.error?.code)) {
    return { status: "refused", message: String(body.error.message) };
  }
  return { status: "unavailable", message: `Unexpected answer from the server (${code})` };
}

/** Checks the address and token without saving anything. */
export async function checkConnection(
  connection: Connection,
): Promise<Exclude<SendResult, { status: "saved" | "refused" }> | { status: "ok" }> {
  const reply = await request(connection, "v1/sessions?from=0&to=1", {});
  if ("status" in reply) return reply;
  if (reply.code === 200 && Array.isArray(reply.body?.sessions)) return { status: "ok" };
  return { status: "unavailable", message: `That address does not look like a Tymora server (${reply.code})` };
}

type Failure = Extract<SendResult, { status: "unauthorized" | "unavailable" }>;

async function request(
  { url, token }: Connection,
  path: string,
  init: RequestInit,
): Promise<Failure | { code: number; body: any }> {
  try {
    const response = await fetch(new URL(path, url.endsWith("/") ? url : `${url}/`), {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${token}` },
      // Never carry the token or activity to an address the user did not enter.
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 401) return { status: "unauthorized" };
    return { code: response.status, body: await response.json().catch(() => undefined) };
  } catch {
    // The original error can repeat request details, so it is not passed on.
    return { status: "unavailable", message: "Could not reach the server" };
  }
}
