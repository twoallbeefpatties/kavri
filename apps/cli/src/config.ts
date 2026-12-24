import type { Connection } from "@tymora/client";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_URL = "http://127.0.0.1:4170";
/** A command should not hang for long. The record is already saved by the time it waits. */
const TIMEOUT_MS = 5_000;

export type Env = Record<string, string | undefined>;

export function configFolder(env: Env): string {
  if (env.TYMORA_HOME) return env.TYMORA_HOME;
  if (process.platform === "win32" && env.APPDATA) return join(env.APPDATA, "tymora");
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "tymora");
}

/** TYMORA_URL and TYMORA_TOKEN win over the saved file, so scripts and agents can have their own token. */
export async function readConnection(env: Env): Promise<Connection | undefined> {
  const saved = await readSaved(configFolder(env));
  const token = env.TYMORA_TOKEN || saved.token;
  return token ? { url: env.TYMORA_URL || saved.url || DEFAULT_URL, token, timeoutMs: TIMEOUT_MS } : undefined;
}

export async function saveConnection(env: Env, { url, token }: Connection) {
  const folder = configFolder(env);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, "config.json");
  // A new file each time, so it is private even if an older one was not.
  await writeFile(`${path}.tmp`, `${JSON.stringify({ url, token }, null, 2)}\n`, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}

async function readSaved(folder: string): Promise<Partial<Connection>> {
  let text: string;
  try {
    text = await readFile(join(folder, "config.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  try {
    return JSON.parse(text) ?? {};
  } catch {
    // The parser's own message can quote the file, and the file holds the token.
    throw new Error(`${join(folder, "config.json")} is damaged. Run "tymora connect" to replace it.`);
  }
}
