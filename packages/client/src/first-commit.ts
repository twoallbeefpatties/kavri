import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * The ID of the commit a repo started from. It is the same in every full copy, whatever the folder or address is called.
 * Undefined with no commits yet, in a copy without its full history, or if git takes too long.
 */
export async function firstCommit(git: string, folder: string, timeoutMs = 10_000): Promise<string | undefined> {
  const ask = async (...args: string[]) =>
    (await run(git, ["--no-replace-objects", "-C", folder, ...args], { timeout: timeoutMs })).stdout.trim();
  try {
    // A shallow copy would give the oldest commit it happens to have.
    if ((await ask("rev-parse", "--is-shallow-repository")) !== "false") return undefined;
    // Following first parents leads to one start, even after another repo was merged in.
    const id = await ask("rev-list", "--first-parent", "--max-parents=0", "HEAD");
    return /^[0-9a-f]{40,64}$/.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}
