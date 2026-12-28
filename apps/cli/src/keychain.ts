import { spawn } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** Where the operating system keeps secrets. An account is the folder a token belongs to. */
export interface Keychain {
  read: (account: string) => Promise<string | undefined>;
  write: (account: string, secret: string) => Promise<void>;
}

/** The keychain should hold the token and did not give it. */
export class KeychainError extends Error {
  constructor() {
    super("The keychain did not give the token. Unlock it, or run kavri connect again.");
  }
}

/** Runs a program and gives what it printed. Fails if it is missing, ends badly, or takes too long. */
export type Exec = (program: string, args: string[], input?: string) => Promise<string>;

/** Long enough to type a password, if the system asks for one. */
const TIMEOUT_MS = 30_000;

const exec: Exec = (program, args, input = "") =>
  new Promise((resolve, reject) => {
    // What the program says about a failure is left out, since it can repeat what it was given.
    const failed = () => reject(new Error(`${program} did not work`));
    const child = spawn(program, args, { stdio: ["pipe", "pipe", "ignore"], timeout: TIMEOUT_MS });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => (out += text));
    child.on("error", failed);
    child.on("close", (code) => (code === 0 ? resolve(out) : failed()));
    // A program that ends early closes its input, which "close" already tells.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });

/** Uses the system's own program, so nothing has to be installed with Kavri. A secret is never an argument, since others can see those. */
export function systemKeychain(platform: string = process.platform, run: Exec = exec): Keychain | undefined {
  if (platform === "linux") {
    const about = (account: string) => ["application", "kavri", "account", account];
    return {
      read: async (account) => (await run("secret-tool", ["lookup", ...about(account)])).trim() || undefined,
      write: async (account, secret) => void (await run("secret-tool", ["store", "--label=Kavri device token", ...about(account)], secret)),
    };
  }
  if (platform === "darwin") {
    return {
      read: async (account) => (await run("security", ["find-generic-password", "-s", "kavri", "-a", account, "-w"])).trim() || undefined,
      write: async (account, secret) => {
        // These would end the quotes below, or start another command.
        if (/["\\\r\n]/.test(account + secret)) throw new Error("This cannot be kept in the keychain");
        await run("security", ["-i"], `add-generic-password -U -s "kavri" -a "${account}" -w "${secret}"\n`);
      },
    };
  }
  if (platform === "win32") {
    // Windows encrypts it for this user on this computer (DPAPI). What comes out is only readable there, so it can be in a file.
    const shell = (script: string, input: string) => run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], input);
    const file = (account: string) => `${account}.token`;
    return {
      read: async (account) =>
        (await shell("$s = ConvertTo-SecureString ([Console]::In.ReadToEnd().Trim()); [Console]::Out.Write([Net.NetworkCredential]::new('', $s).Password)", await readFile(file(account), "utf8"))).trim() || undefined,
      write: async (account, secret) => {
        const sealed = await shell("$s = ConvertTo-SecureString ([Console]::In.ReadToEnd().Trim()) -AsPlainText -Force; [Console]::Out.Write((ConvertFrom-SecureString $s))", secret);
        // Never what came in, whatever the program did.
        if (!/^[0-9a-f]+$/i.test(sealed.trim())) throw new Error("Windows did not encrypt it");
        await mkdir(dirname(file(account)), { recursive: true });
        await writeFile(`${file(account)}.tmp`, sealed.trim(), { mode: 0o600 });
        await rename(`${file(account)}.tmp`, file(account));
      },
    };
  }
  return undefined;
}
