import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { downloadExtension } from "../src/update.js";

let folder: string;
beforeEach(() => (folder = mkdtempSync(join(tmpdir(), "kavri-update-"))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const answer = (body: string, { status = 200, url = "https://files.example/x" } = {}) => {
  const asked: string[] = [];
  const get = (async (from: string) => {
    asked.push(from);
    return Object.defineProperty(new Response(body, { status }), "url", { value: url });
  }) as unknown as typeof fetch;
  return { asked, get };
};

it("takes the file from Kavri's own releases", async () => {
  const { asked, get } = answer("PK-file");
  const path = join(folder, "new", "update.vsix");
  await downloadExtension("1.2.3", path, get);
  expect(asked).toEqual(["https://github.com/twoallbeefpatties/kavri/releases/download/v1.2.3/kavri-vscode-1.2.3.vsix"]);
  expect(readFileSync(path, "utf8")).toBe("PK-file");
});

it("refuses what is not a release, or not an extension", async () => {
  const path = join(folder, "update.vsix");
  for (const release of ["../../evil", "1.2.3/../../x", "0.0.1", ""]) {
    const { asked, get } = answer("PK");
    await expect(downloadExtension(release, path, get)).rejects.toThrow();
    expect(asked).toEqual([]);
  }
  await expect(downloadExtension("1.2.3", path, answer("<html>").get)).rejects.toThrow();
  await expect(downloadExtension("1.2.3", path, answer("PK", { status: 404 }).get)).rejects.toThrow();
  await expect(downloadExtension("1.2.3", path, answer("PK", { url: "http://files.example/x" }).get)).rejects.toThrow();
  expect(existsSync(path)).toBe(false);
});
