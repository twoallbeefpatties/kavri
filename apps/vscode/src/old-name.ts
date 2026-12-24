import { mkdir, readdir, rename } from "node:fs/promises";
import { dirname, join } from "node:path";

/** This extension was called Tymora until December 2026. VS Code sees the two as different extensions. */
export const OLD_ID = "tymora.tymora-vscode";

/** Brings over what the old extension had not uploaded yet. Returns how many records there were. */
export async function moveOldRecords(folder: string): Promise<number> {
  let moved = 0;
  for (const part of [["waiting"], ["refused"], ["marks", "waiting"], ["marks", "refused"]]) {
    const from = join(dirname(folder), OLD_ID, ...part);
    const to = join(folder, ...part);
    const names = await readdir(from).catch(() => []);
    if (names.length > 0) await mkdir(to, { recursive: true, mode: 0o700 });
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      // The old one may still run, and upload a record first.
      await rename(join(from, name), join(to, name)).then(() => moved++, () => undefined);
    }
  }
  return moved;
}
