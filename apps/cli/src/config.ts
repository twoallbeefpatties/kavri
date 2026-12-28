import { isPrivate, type Connection, type KeyStore } from "@kavri/client";
import type { TimerTask } from "@kavri/core";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { KeychainError, type Keychain } from "./keychain.js";

export const DEFAULT_URL = "http://127.0.0.1:4170";
/** A command should not hang for long. The record is already saved by the time it waits. */
const TIMEOUT_MS = 5_000;

export type Env = Record<string, string | undefined>;

export function configFolder(env: Env): string {
  if (env.KAVRI_HOME) return env.KAVRI_HOME;
  if (process.platform === "win32" && env.APPDATA) return join(env.APPDATA, "kavri");
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "kavri");
}

/** KAVRI_URL and KAVRI_TOKEN win over the saved file, so scripts and agents can have their own token. */
export async function readConnection(env: Env, keychain?: Keychain): Promise<Connection | undefined> {
  const folder = configFolder(env);
  const saved = await readSaved(folder);
  if (!env.KAVRI_TOKEN && env.KAVRI_URL && !isPrivate(env.KAVRI_URL)) {
    throw new Error("KAVRI_URL has to start with https://, or your saved token could be read on the way.");
  }
  let token = env.KAVRI_TOKEN || saved.token;
  if (!token && saved.keychain) {
    token = await keychain?.read(folder).catch(() => undefined);
    if (!token) throw new KeychainError();
  }
  return token ? { url: env.KAVRI_URL || saved.url || DEFAULT_URL, token, timeoutMs: TIMEOUT_MS } : undefined;
}

/**
 * Where records wait. A token from the environment gets a place of its own beside a saved connection, since it can be
 * someone else's or an agent's, and would otherwise upload the person's records as its own.
 */
export async function queueFolder(env: Env): Promise<string> {
  const folder = join(configFolder(env), "marks");
  if (!env.KAVRI_TOKEN) return folder;
  // A damaged file must not stop a record from being saved.
  const saved = await readSaved(configFolder(env)).catch(() => ({ keychain: true, token: undefined }));
  if (saved.token === env.KAVRI_TOKEN || (!saved.token && !saved.keychain)) return folder;
  return `${folder}-${createHash("sha256").update(env.KAVRI_TOKEN).digest("hex").slice(0, 16)}`;
}

/** Whether the token is in the keychain, and so what waits can be encrypted too. Not for scripts that bring their own. */
export const usesKeychain = async (env: Env) => !env.KAVRI_TOKEN && (await readSaved(configFolder(env))).keychain === true;

/** The keys of the records that wait. A keychain that is locked and one without the key look the same. */
export const queueKeys = (env: Env, keychain: Keychain): KeyStore => ({
  read: (id) => keychain.read(`${configFolder(env)}-queue-${id}`).catch(() => undefined),
  write: (id, secret) => keychain.write(`${configFolder(env)}-queue-${id}`, secret),
});

/** Keeps the token in the keychain, or without one in a file only this user can read. Never in a file because a keychain failed. */
export async function saveConnection(env: Env, { url, token }: Connection, keychain?: Keychain): Promise<void> {
  const folder = configFolder(env);
  const kept = keychain !== undefined;
  if (kept && !(await keeps(keychain, folder, token))) throw new Error("The keychain did not keep the token, so nothing was saved.");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, "config.json");
  // A new file each time, so it is private even if an older one was not.
  await writeFile(`${path}.tmp`, `${JSON.stringify({ url, keychain: kept, ...(!kept && { token }) }, null, 2)}\n`, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}

/** The address of a token that is in the file only because a version without the keychain put it there. */
export async function oldTokenFor(env: Env): Promise<string | undefined> {
  const { url = DEFAULT_URL, token, keychain } = await readSaved(configFolder(env));
  return !env.KAVRI_TOKEN && token && keychain === undefined ? url : undefined;
}

/** Tries it with something that is no secret. A keychain can take a secret and not give it again. */
export async function works(keychain: Keychain, account: string): Promise<boolean> {
  return keeps(keychain, `${account}-check`, "kavri");
}

async function keeps(keychain: Keychain, account: string, secret: string): Promise<boolean> {
  try {
    await keychain.write(account, secret);
    return (await keychain.read(account)) === secret;
  } catch {
    return false;
  }
}

/** The tasks last seen, so a timer can be started for one while the server is out of reach. */
export async function saveTasks(env: Env, url: string, tasks: readonly TimerTask[]) {
  const folder = configFolder(env);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, "tasks.json");
  // Commands can run at the same time, so each writes its own file first.
  await writeFile(`${path}.${process.pid}.tmp`, JSON.stringify({ url, tasks }), { mode: 0o600 });
  await rename(`${path}.${process.pid}.tmp`, path);
}

/** None if they are from another server, since a task there is not the same one here. */
export async function savedTasks(env: Env, url: string | undefined): Promise<TimerTask[]> {
  try {
    const saved = JSON.parse(await readFile(join(configFolder(env), "tasks.json"), "utf8"));
    return saved?.url === url && Array.isArray(saved.tasks) ? saved.tasks : [];
  } catch {
    // Only a copy, so a missing or damaged one is the same as none.
    return [];
  }
}

async function readSaved(folder: string): Promise<Partial<Connection> & { keychain?: boolean }> {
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
    throw new Error(`${join(folder, "config.json")} is damaged. Run "kavri connect" to replace it.`);
  }
}
