import { afterEach, describe, expect, it, vi } from "vitest";
import { Api } from "../src/api.js";

afterEach(() => vi.unstubAllGlobals());
const answer = (body: BodyInit | null, status = 200) => vi.stubGlobal("fetch", async () => new Response(body, { status }));

describe("an answer from the server", () => {
  it("that was cut off is an error, not an empty answer", async () => {
    answer(new ReadableStream({
      start(stream) {
        stream.enqueue(new TextEncoder().encode('{"drafts":['));
        stream.error(new Error("connection lost"));
      },
    }));
    await expect(new Api().timer()).rejects.toThrow("Could not reach the server");
  });

  it("can be empty, or an error that is not from Kavri", async () => {
    answer(null, 204);
    await expect(new Api().timer()).resolves.toBeUndefined();
    answer("<h1>Bad gateway</h1>", 502);
    await expect(new Api().timer()).rejects.toThrow("(502)");
    answer("<h1>Log in</h1>");
    await expect(new Api().timer()).rejects.toThrow("Something other than Kavri answered");
  });
});
