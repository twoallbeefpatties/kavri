import { execFile, spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const TIMEOUT_MS = 5_000;
/** This many failures in a row means that this computer cannot say. */
const GIVE_UP_AFTER = 3;
/** Readings come once a minute, so a longer wait means that the computer slept. */
export const SLEPT_MS = 90_000;
/** Right after waking, input cannot always be told from waking itself, so look again after this. */
export const LOOK_AGAIN_MS = 10_000;

/**
 * Turns idle times into the time of the last input.
 * A Mac's count can stand still while it sleeps, which would make waking by itself look like someone typing.
 */
export class LastInput {
  #seen: { now: number; idle: number; raw: number; input: number } | undefined;

  at(idle: number, now: number): number {
    const raw = now - idle;
    const before = this.#seen;
    // Real input after waking makes the count smaller than it was. If it only grew, nobody has touched anything.
    const slept = before !== undefined && now - before.now > SLEPT_MS && idle >= before.idle;
    // Two readings of the same input can differ a little.
    const same = before !== undefined && (slept || raw <= before.raw + 1000);
    const input = same ? before.input : raw;
    this.#seen = { now, idle, raw, input };
    return input;
  }
}

/** How long ago the keyboard, mouse, or trackpad was last used in any app. One number, and nothing about what was done. */
export interface IdleClock {
  /** Milliseconds, or undefined if it is not known right now. */
  read(): Promise<number | undefined>;
  /** False once it is clear that this computer does not tell. */
  readonly works: boolean;
  dispose(): void;
}

export function idleClock(platform: NodeJS.Platform = process.platform): IdleClock {
  if (platform === "win32") return new WindowsClock();
  if (platform === "darwin") return new CommandClock([mac]);
  if (platform === "linux") return new CommandClock([gnome, x11]);
  return noClock;
}

export const noClock: IdleClock = { read: async () => undefined, works: false, dispose: () => {} };

const ask = async (command: string, args: string[]) => (await run(command, args, { timeout: TIMEOUT_MS })).stdout;

async function mac() {
  const nanoseconds = /"HIDIdleTime" = (\d+)/.exec(await ask("/usr/sbin/ioreg", ["-r", "-d1", "-c", "IOHIDSystem"]))?.[1];
  return nanoseconds === undefined ? undefined : Number(nanoseconds) / 1e6;
}
async function gnome() {
  const path = "/org/gnome/Mutter/IdleMonitor/Core";
  const text = await ask("gdbus", ["call", "--session", "--dest", "org.gnome.Mutter.IdleMonitor", "--object-path", path, "--method", "org.gnome.Mutter.IdleMonitor.GetIdletime"]);
  return milliseconds(/uint64 (\d+)/.exec(text)?.[1]);
}
const x11 = async () => milliseconds(/^(\d+)\s*$/.exec(await ask("xprintidle", []))?.[1]);
const milliseconds = (text: string | undefined) => (text === undefined ? undefined : Number(text));

/** Runs a short command each time. */
class CommandClock implements IdleClock {
  #ways: (() => Promise<number | undefined>)[];
  #failures = 0;

  constructor(ways: (() => Promise<number | undefined>)[]) {
    this.#ways = ways;
  }

  get works() {
    return this.#failures < GIVE_UP_AFTER;
  }

  async read() {
    if (!this.works) return undefined;
    for (const way of this.#ways) {
      const idle = await way().catch(() => undefined);
      if (idle === undefined) continue;
      this.#ways = [way];
      this.#failures = 0;
      return Math.round(idle);
    }
    this.#failures++;
    return undefined;
  }

  dispose() {}
}

const EVERY_S = 5;
/** Windows has no command for this. Starting PowerShell is slow, so one keeps running, and ends when VS Code does. */
const script = (parent: number) => `
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Kavri -Name Input -MemberDefinition @'
public struct Last { public uint Size; public uint Time; }
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref Last last);
'@
while (Get-Process -Id ${parent} -ErrorAction SilentlyContinue) {
  $last = New-Object 'Kavri.Input+Last'
  $last.Size = 8
  if (-not [Kavri.Input]::GetLastInputInfo([ref]$last)) { exit 1 }
  $now = [int64][Environment]::TickCount
  if ($now -lt 0) { $now += 4294967296 }
  $idle = $now - [int64]$last.Time
  if ($idle -lt 0) { $idle += 4294967296 }
  [Console]::WriteLine($idle)
  Start-Sleep -Seconds ${EVERY_S}
}`;

class WindowsClock implements IdleClock {
  readonly #process: ChildProcess;
  #input: number | undefined;
  #heardAt = 0;
  works = true;

  constructor() {
    const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const encoded = Buffer.from(script(process.pid), "utf16le").toString("base64");
    this.#process = spawn(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const stopped = () => (this.works = false);
    this.#process.on("error", stopped).on("exit", stopped);
    this.#process.stdout!.on("data", (data: Buffer) => {
      const idle = Number(data.toString().trim().split(/\s+/).at(-1));
      if (!Number.isFinite(idle)) return;
      this.#heardAt = Date.now();
      this.#input = this.#heardAt - idle;
    });
  }

  async read() {
    const now = Date.now();
    return this.#input !== undefined && now - this.#heardAt < 3 * EVERY_S * 1000 ? now - this.#input : undefined;
  }

  dispose() {
    this.#process.kill();
  }
}
