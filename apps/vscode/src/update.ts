import { extensionFile, releaseOf } from "@kavri/core";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const MOST_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

/**
 * Downloads the extension of a release to a file. The server only says which release it is: the file always comes from
 * Kavri's own releases on GitHub, or a server could put any program on its people's computers.
 */
export async function downloadExtension(release: string, path: string, get: typeof fetch = fetch): Promise<void> {
  if (!releaseOf(release)) throw new Error("That is not a release");
  const response = await get(extensionFile(release), { signal: AbortSignal.timeout(TIMEOUT_MS) });
  // GitHub passes this on to the address where it keeps files.
  if (!response.ok || !response.url.startsWith("https://")) throw new Error(`GitHub answered with ${response.status}`);
  const file = new Uint8Array(await response.arrayBuffer());
  // An extension is a zip file, so an error page cannot pass for one.
  if (file.length > MOST_BYTES || file[0] !== 0x50 || file[1] !== 0x4b) throw new Error("That file is not an extension");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, file);
}
