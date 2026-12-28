import { randomBytes } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyBaseLogger } from "fastify";
import { buildApp } from "./app.js";
import { cleanEmail, isEmail } from "./access.js";
import { Daily, filesIn } from "./daily.js";
import { BackupError, backUp, restore, tryRestore, useOldName, type Counts } from "./backup.js";
import { WrongKey, type Keys } from "./secrets.js";
import { Store } from "./store.js";

const usage = `Usage:
  server                        Start the server
  server user add <email>       Add a person and show their link. The first is the owner
  server user list              List people
  server user link <email>      Make a new password link, such as for a forgotten password
  server user two-factor-off <email>
                                Let someone sign in without their authenticator app
  server device add <name>      Create a device and show its token once
                                (--for <email> says whose, if there are several people)
  server device list            List devices
  server device revoke <id>     Stop a device from connecting
  server backup <file>          Copy the database, even while the server runs. "-" prints it
  server restore <file>         Replace the database with a backup. "-" reads it. Stop the server first
  server check-backup [file]    Restore a backup into a temporary place, say what it holds, and delete that
                                again. Without a file, checks the newest daily backup and its copy
  server forget-secrets         For a lost KAVRI_SECRET_KEY: turns off everyone's two-factor, and removes GitHub
                                tokens and calendar addresses, which cannot be read without it. Stop the server first

Settings (environment variables):
  KAVRI_DB     Database file   (default ./data/kavri.sqlite)
  KAVRI_HOST   Listen address  (default 127.0.0.1, this computer only)
  KAVRI_PORT   Port            (default 4170)
  KAVRI_SECRET_KEY       Encrypts the secrets in the database, and backups without a password of their own.
                         At least 32 characters, such as from "openssl rand -hex 32". Keep a copy elsewhere
  KAVRI_BACKUPS          Folder for the daily backups (default "backups" next to the database)
  KAVRI_BACKUP_COPY      A second folder, on another disk or computer, that each one is copied to.
                         It must exist already
  KAVRI_BACKUP_KEEP      How many daily backups to keep (default 14, 0 turns them off)
  KAVRI_BACKUP_PASSWORD  Encrypts every backup. Needed to restore one, so keep a copy elsewhere`;

async function main(args: string[]) {
  const [command, action, ...rest] = args;
  if (command !== undefined && !["device", "user", "backup", "restore", "check-backup", "forget-secrets"].includes(command)) return fail(usage);

  const port = Number(process.env.KAVRI_PORT ?? 4170);
  if (!Number.isInteger(port) || port < 0 || port > 65535) return fail("KAVRI_PORT must be a port number");

  const keep = Number(process.env.KAVRI_BACKUP_KEEP || 14);
  if (!Number.isInteger(keep) || keep < 0) return fail("KAVRI_BACKUP_KEEP must be a whole number, or 0 for no daily backups");
  const password = process.env.KAVRI_BACKUP_PASSWORD || undefined;
  if (password && password.length < 12) return fail("KAVRI_BACKUP_PASSWORD must have at least 12 characters");

  const secretKey = process.env.KAVRI_SECRET_KEY?.trim() || undefined;
  if (secretKey && secretKey.length < 32) return fail('KAVRI_SECRET_KEY must have at least 32 characters. "openssl rand -hex 32" makes a good one');
  // A key that only this computer has must not lock a backup, which is there for when this computer is gone.
  const passwords = [password, secretKey].filter((value) => value !== undefined);

  // New files are readable by this user only. Has no effect on Windows.
  process.umask(0o077);
  const path = resolve(process.env.KAVRI_DB ?? "data/kavri.sqlite");
  mkdirSync(dirname(path), { recursive: true });
  try {
    if (useOldName(path)) console.error(`Renamed tymora.sqlite to ${path}`);
  } catch (error) {
    if (!(error instanceof BackupError)) throw error;
    return fail(error.message);
  }
  // These come before the database is opened, since opening it may upgrade it.
  if (command === "backup" || command === "restore") {
    const file = [action, ...rest].join(" ").trim();
    if (!file) return fail(usage);
    try {
      await (command === "backup" ? makeBackup(path, file, passwords[0]) : restoreBackup(path, file, passwords, secretKey));
    } catch (error) {
      const known = error instanceof BackupError || (error as NodeJS.ErrnoException).code !== undefined;
      if (!known) throw error;
      fail((error as Error).message);
    }
    return;
  }
  const folder = resolve(process.env.KAVRI_BACKUPS || join(dirname(path), "backups"));
  const copyTo = process.env.KAVRI_BACKUP_COPY ? resolve(process.env.KAVRI_BACKUP_COPY) : undefined;
  if (command === "check-backup") {
    const file = [action, ...rest].join(" ").trim();
    return checkBackups(path, file ? [file] : [folder, ...(copyTo ? [copyTo] : [])].map(newestIn), passwords, keysFor(path, secretKey));
  }
  if (command === "forget-secrets") return forgetSecrets(path, keysFor(path, secretKey));
  let store: Store;
  try {
    store = new Store(path, { ...keysFor(path, secretKey), make: () => makeKey(path), change: command === undefined });
  } catch (error) {
    if (!(error instanceof WrongKey)) throw error;
    return fail(`${error.message} Set KAVRI_SECRET_KEY to the right one. If it is lost, see "server forget-secrets".`);
  }

  if (command !== undefined) {
    try {
      if (command === "device") manageDevices(store, action, rest);
      else manageUsers(store, action, rest.join(" ").trim(), port);
    } finally {
      store.close();
    }
    return;
  }

  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  const webRoot = fileURLToPath(new URL("../../web/dist", import.meta.url));
  if (copyTo === folder) {
    store.close();
    return fail("KAVRI_BACKUP_COPY must be another folder than the one for the daily backups");
  }
  let log: FastifyBaseLogger | undefined;
  const daily = new Daily({
    store,
    path,
    folder,
    copyTo,
    keep,
    password: passwords[0],
    log: { info: (message) => log?.info(message), error: (error, message) => log?.error(error, message) },
  });
  const app = await buildApp({ store, logger: true, version, backups: () => daily.status(), ...(existsSync(webRoot) ? { webRoot } : {}) });
  log = app.log;
  if (!secretKey) log.warn(`KAVRI_SECRET_KEY is not set, so the key for the secrets in the database is in ${keyFile(path)}, right next to it. Set one, and keep a copy elsewhere`);
  if (keep > 0 && passwords.length === 0) log.warn("The daily backups are not encrypted. They hold everyone's time and password hashes. Set KAVRI_SECRET_KEY or KAVRI_BACKUP_PASSWORD to encrypt them");
  app.addHook("onClose", async () => {
    await daily.stop();
    store.close();
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void app.close());
  try {
    await app.listen({ host: process.env.KAVRI_HOST ?? "127.0.0.1", port });
    daily.start();
  } catch (error) {
    await app.close();
    throw error;
  }
}

const summary = (counts: Counts) =>
  `${counts.users} people, ${counts.devices} devices, ${counts.entries} accepted or deleted entries, and ${counts.events + counts.marks} recorded signals`;

/** Messages go to stderr, since the backup itself may be going to stdout. */
async function makeBackup(path: string, file: string, password?: string) {
  if (file === "-" && process.stdout.isTTY) return fail("Send it to a file, such as: server backup - > kavri-backup.sqlite");
  const counts = await backUp(path, file === "-" ? process.stdout : resolve(file), password);
  console.error(
    `Backed up ${summary(counts)}. ` +
      (password ? `It is encrypted with ${process.env.KAVRI_BACKUP_PASSWORD ? "KAVRI_BACKUP_PASSWORD" : "KAVRI_SECRET_KEY"}.` : "It is not encrypted and holds everyone's time, so keep it somewhere private."),
  );
}

/** The newest daily backup in a folder, or the folder if it has none, so the message can name it. */
function newestIn(folder: string): string {
  try {
    const [newest] = filesIn(folder);
    return newest ? join(folder, newest.name) : folder;
  } catch {
    return folder;
  }
}

/** Every one is tried, even after one fails. */
async function checkBackups(path: string, files: string[], passwords: string[], keys: Keys) {
  for (const file of files) {
    try {
      if (file === "-" && process.stdin.isTTY) return fail("Send it a file, such as: server check-backup - < kavri-backup.sqlite");
      if (file !== "-" && (!existsSync(file) || statSync(file).isDirectory())) throw new BackupError("There is no backup here.");
      const from = file === "-" ? process.stdin : createReadStream(resolve(file));
      const { counts, newest } = await tryRestore(path, from, new Date(), passwords, (copy) => new Store(copy, keys).close());
      console.error(`${file}: can be restored. It holds ${summary(counts)}.${newest === null ? "" : ` The newest is from ${new Date(newest).toISOString().slice(0, 16).replace("T", " ")} UTC.`}`);
    } catch (error) {
      const known = error instanceof BackupError || error instanceof WrongKey || (error as NodeJS.ErrnoException).code !== undefined;
      if (!known) throw error;
      fail(`${file}: ${(error as Error).message}`);
    }
  }
}

async function restoreBackup(path: string, file: string, passwords: string[], secretKey?: string) {
  if (file === "-" && process.stdin.isTTY) return fail("Send it a file, such as: server restore - < kavri-backup.sqlite");
  const { counts, kept } = await restore(path, file === "-" ? process.stdin : createReadStream(resolve(file)), new Date(), passwords);
  // Brings an older backup up to date now, rather than when the server starts.
  const store = new Store(path);
  store.audit.add({ via: "command", area: "server", action: "restored", detail: "Anything after the backup is gone, from this log too" }, Date.now());
  store.close();
  let fits = true;
  try {
    new Store(path, keysFor(path, secretKey)).close();
  } catch (error) {
    if (!(error instanceof WrongKey)) throw error;
    fits = false;
  }
  console.error(
    `Restored ${summary(counts)}.${kept ? `\nThe database from before is at ${kept}` : ""}\n` +
      "Everyone has to sign in again. Passwords, and devices you stopped since the backup, are back as they were, so check them." +
      (fits ? "" : '\nIts secrets were encrypted with another key. Set KAVRI_SECRET_KEY to that one before you start the server. If it is lost, see "server forget-secrets".'),
  );
}

/** For a server without KAVRI_SECRET_KEY. Backups never have it. */
const keyFile = (path: string) => `${path}.key`;

function keysFor(path: string, key: string | undefined): Keys {
  return { key, made: existsSync(keyFile(path)) ? readFileSync(keyFile(path), "utf8").trim() || undefined : undefined };
}

function makeKey(path: string): string {
  const key = randomBytes(32).toString("hex");
  writeFileSync(keyFile(path), `${key}\n`, { mode: 0o600, flag: "wx", flush: true });
  return key;
}

function forgetSecrets(path: string, keys: Keys) {
  if (!existsSync(path)) return fail(`There is no database at ${path}`);
  if (keys.key ?? keys.made) {
    try {
      new Store(path, keys).close();
      return fail("The key fits, so nothing has to be forgotten. Nothing was changed.");
    } catch (error) {
      if (!(error instanceof WrongKey)) throw error;
    }
  }
  const store = new Store(path);
  store.forgetSecrets(Date.now());
  store.close();
  console.log("Forgotten. Two-factor is off for everyone, and GitHub and calendars have to be connected again. Start the server now.");
}

/** What the command line does is in the audit log too, without a name, since anyone at the server can run it. */
const noted = <T>(store: Store, person: string | null | undefined, area: "people" | "devices", action: string, detail: string, work: () => T): T =>
  store.together(() => {
    const result = work();
    const user = person ? store.user(person) : undefined;
    store.audit.add({ via: "command", area, action, ...(user && { person: user }), detail }, Date.now());
    return result;
  });

function manageUsers(store: Store, action: string | undefined, value: string, port: number) {
  const showLink = (id: string) =>
    console.log(
      `Open this once to choose a password. Change the start if you reach Kavri at another address.\n` +
        `http://127.0.0.1:${port}/#join=${store.createPasswordLink(id, Date.now())}`,
    );
  if (action === "add" && value) {
    const email = cleanEmail(value);
    if (!isEmail(email)) return fail("Give an email, such as sam@example.com.");
    const user = store.together(() => {
      const added = store.createUser({ email, name: email.split("@")[0]!, role: "user" }, Date.now());
      if (added) store.notePersonChange(undefined, added, "added", added.role, Date.now());
      return added;
    });
    if (!user) return fail("Someone already has that email. Use 'user link' for a new link.");
    console.log(`Added ${user.email} (${user.role})\n`);
    showLink(user.id);
  } else if (action === "list") {
    const users = store.users();
    if (users.length === 0) console.log("No people yet. Open the web app to make the first account.");
    for (const user of users) console.log(`${user.email}  ${user.role}  ${user.status}`);
  } else if (action === "link" && value) {
    const user = store.userByEmail(value);
    if (!user) return fail("No one has that email. Run 'user list' to see everyone.");
    if (user.status === "disabled") return fail("That account is turned off.");
    noted(store, user.id, "people", "link", "", () => showLink(user.id));
  } else if (action === "two-factor-off" && value) {
    const user = store.userByEmail(value);
    if (!user) return fail("No one has that email. Run 'user list' to see everyone.");
    const was = user.twoFactor && noted(store, user.id, "people", "two_factor_off", "", () => store.removeAuthenticator(user.id));
    console.log(was ? `${user.email} can sign in with only a password now.` : "It was already off.");
  } else {
    fail(usage);
  }
}

/** Whose device it is: the person named, or the only one there is. */
function personFor(store: Store, email: string | undefined): string | null | undefined {
  if (email !== undefined) return store.userByEmail(email)?.id;
  const users = store.users();
  // Before the first account, a device belongs to whoever makes it.
  return users.length === 0 ? null : users.length === 1 ? users[0]!.id : undefined;
}

function manageDevices(store: Store, action: string | undefined, words: string[]) {
  const option = words.indexOf("--for");
  const email = option < 0 ? undefined : (words[option + 1] ?? "");
  const value = words.filter((_, index) => option < 0 || (index !== option && index !== option + 1)).join(" ").trim();
  if (action === "add" && value) {
    const person = personFor(store, email);
    if (person === undefined) return fail("Say whose device it is with --for <email>. Run 'user list' to see everyone.");
    const { device, token } = noted(store, person, "devices", "device_added", value, () => store.createDevice(value, person));
    console.log(`Added ${device.name} (${device.id})\n\nToken, shown only once:\n${token}`);
  } else if (action === "list") {
    const devices = store.listDevices();
    if (devices.length === 0) console.log("No devices yet.");
    for (const device of devices) {
      console.log(`${device.id}  ${device.revokedAt === null ? "active " : "revoked"}  ${device.name}${device.email ? `  (${device.email})` : ""}`);
    }
  } else if (action === "revoke" && value) {
    const found = store.listDevices().find(({ id, revokedAt }) => id === value && revokedAt === null);
    const owner = found?.email ? store.userByEmail(found.email)?.id : undefined;
    if (found && noted(store, owner, "devices", "device_removed", found.name, () => store.revokeDevice(value))) console.log("Revoked. Its token no longer works.");
    else fail("No active device has that ID. Run 'device list' to see them.");
  } else {
    fail(usage);
  }
}

function fail(message: string) {
  console.error(message);
  process.exitCode = 1;
}

await main(process.argv.slice(2));
