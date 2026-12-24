import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { firstCommit } from "../src/index.js";

let folder: string;
beforeEach(() => (folder = mkdtempSync(join(tmpdir(), "kavri-first-"))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" }).toString().trim();
const commit = (cwd: string, text: string) => git(cwd, "commit", "--allow-empty", "-q", "-m", text);

it("is the same in a full copy and on every branch, and unknown in a shallow one", async () => {
  const app = join(folder, "app");
  git(folder, "init", "-q", app);
  expect(await firstCommit("git", app)).toBeUndefined();
  commit(app, "one");
  const first = git(app, "rev-parse", "HEAD");
  commit(app, "two");
  git(app, "checkout", "-q", "-b", "other");
  commit(app, "three");
  expect(await firstCommit("git", app)).toBe(first);

  const url = pathToFileURL(app).href;
  git(folder, "clone", "-q", url, "copy");
  expect(await firstCommit("git", join(folder, "copy"))).toBe(first);
  git(folder, "clone", "-q", "--depth", "1", url, "shallow");
  expect(await firstCommit("git", join(folder, "shallow"))).toBeUndefined();
});

it("stays the same after another repo is merged in", async () => {
  const [app, lib] = [join(folder, "app"), join(folder, "lib")];
  for (const repo of [app, lib]) {
    git(folder, "init", "-q", repo);
    commit(repo, `start of ${repo}`);
  }
  const first = git(app, "rev-parse", "HEAD");
  git(app, "fetch", "-q", lib, "HEAD");
  git(app, "merge", "-q", "--allow-unrelated-histories", "-m", "merge", "FETCH_HEAD");
  expect(await firstCommit("git", app)).toBe(first);
});

it("is unknown outside a repo, or without git", async () => {
  expect(await firstCommit("git", folder)).toBeUndefined();
  expect(await firstCommit("no-such-git", folder)).toBeUndefined();
});
