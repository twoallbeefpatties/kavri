import { repoContext, type WorkContext } from "@tymora/core";
import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** The repo and branch of a folder, or undefined if it is not in one or git is missing. */
export async function gitContext(folder: string): Promise<WorkContext | undefined> {
  const git = (...args: string[]) =>
    run("git", ["-C", folder, ...args]).then(
      ({ stdout }) => stdout.replace(/\r?\n$/, ""),
      () => undefined,
    );

  const root = await git("rev-parse", "--show-toplevel");
  if (!root) return undefined;
  const [branch, remotes] = await Promise.all([
    git("symbolic-ref", "--short", "-q", "HEAD"),
    git("config", "--get-regexp", String.raw`^remote\..*\.url$`),
  ]);
  return repoContext({
    folder: basename(root),
    branch,
    remotes: (remotes ?? "").split(/\r?\n/).flatMap((line) => {
      const match = /^remote\.(.+)\.url (.+)$/.exec(line);
      return match ? [{ name: match[1]!, url: match[2]! }] : [];
    }),
  });
}
