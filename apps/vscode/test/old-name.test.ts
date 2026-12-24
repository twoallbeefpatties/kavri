import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { moveOldRecords, OLD_ID } from "../src/old-name.js";

let storage: string;
beforeEach(() => (storage = mkdtempSync(join(tmpdir(), "kavri-old-"))));
afterEach(() => rmSync(storage, { recursive: true, force: true }));

it("brings over records the old extension had not sent, once", async () => {
  for (const part of ["waiting", join("marks", "refused")]) {
    mkdirSync(join(storage, OLD_ID, part), { recursive: true });
    writeFileSync(join(storage, OLD_ID, part, "1-a.json"), "{}");
    writeFileSync(join(storage, OLD_ID, part, "2-b.json.tmp"), "half");
  }
  const folder = join(storage, "kavri.kavri-vscode");
  expect(await moveOldRecords(folder)).toBe(2);
  expect(readdirSync(join(folder, "waiting"))).toEqual(["1-a.json"]);
  expect(readdirSync(join(folder, "marks", "refused"))).toEqual(["1-a.json"]);
  expect(await moveOldRecords(folder)).toBe(0);
});

it("does nothing when there was no old extension", async () => {
  expect(await moveOldRecords(join(storage, "kavri.kavri-vscode"))).toBe(0);
});
