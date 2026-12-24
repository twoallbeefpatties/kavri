import { describe, expect, it } from "vitest";
import { isNewer, releaseOf, updateFor } from "../src/index.js";

describe("releases", () => {
  it("orders versions by their numbers", () => {
    const inOrder = ["0.1.1", "0.2.0-rc.1", "0.2.0-rc.2", "0.2.0-rc.10", "0.2.0", "0.10.0", "1.0.0"];
    for (const [i, a] of inOrder.entries()) for (const [j, b] of inOrder.entries()) expect(isNewer(a, b), `${a} ${b}`).toBe(i > j);
    expect(isNewer("nonsense", "0.1.0")).toBe(false);
  });

  it("knows nothing about copies built from source", () => {
    expect(["0.0.1", "0.0.29812345", "", "v1.2.3", undefined].map(releaseOf)).toEqual(Array(5).fill(undefined));
    expect(releaseOf("0.2.0")).toBe("0.2.0");
  });

  it("says which side is old", () => {
    expect(updateFor("the extension", "0.2.0", "0.3.0")).toEqual({
      text: "Version 0.3.0 of the extension is out. You have 0.2.0.",
      url: "https://github.com/twoallbeefpatties/kavri/releases/tag/v0.3.0",
      release: "0.3.0",
    });
    expect(updateFor("the extension", "0.3.0", "0.2.0")?.text).toBe("The server has version 0.2.0, older than the extension (0.3.0). Update the server.");
    for (const [own, server] of [["0.2.0", "0.2.0"], ["0.0.1", "0.3.0"], ["0.2.0", undefined], ["0.2.0", "<b>9.9.9"]] as const) {
      expect(updateFor("the extension", own, server)).toBeUndefined();
    }
  });
});
