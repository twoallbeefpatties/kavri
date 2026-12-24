import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto";
import { createReadStream, createWriteStream, openSync, closeSync, readSync, statSync } from "node:fs";
import type { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * An encrypted backup: a first line that says so, a salt, a nonce, the data (AES-256-GCM), and a 16-byte tag at
 * the end. The tag covers all of it, so a wrong password or a changed file is always noticed.
 */
const MARK = Buffer.from("TYMORA-BACKUP-1\n");
const SALT = 16;
const NONCE = 12;
const TAG = 16;
const HEAD = MARK.length + SALT + NONCE;

const keyFrom = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) => {
    const cost = { N: 131_072, r: 8, p: 1 };
    scrypt(password.normalize("NFKC"), salt, 32, { ...cost, maxmem: 256 * cost.N * cost.r }, (error, key) => (error ? reject(error) : resolve(key)));
  });

/** Leaves `to` open, since it may be the terminal's output. */
export async function seal(from: string, to: Writable, password: string) {
  const head = Buffer.concat([MARK, randomBytes(SALT), randomBytes(NONCE)]);
  const cipher = createCipheriv("aes-256-gcm", await keyFrom(password, head.subarray(MARK.length, -NONCE)), head.subarray(-NONCE));
  cipher.setAAD(head);
  to.write(head);
  await pipeline(createReadStream(from), cipher, to, { end: false });
  to.write(cipher.getAuthTag());
}

export const isSealed = (path: string) => read(path, 0, MARK.length).equals(MARK);

/** Returns false if the password is wrong or the file was changed. Then nothing in `to` can be trusted. */
export async function unseal(from: string, to: string, password: string): Promise<boolean> {
  const { size } = statSync(from);
  if (size < HEAD + TAG) return false;
  const head = read(from, 0, HEAD);
  const decipher = createDecipheriv("aes-256-gcm", await keyFrom(password, head.subarray(MARK.length, -NONCE)), head.subarray(-NONCE));
  decipher.setAAD(head);
  decipher.setAuthTag(read(from, size - TAG, TAG));
  // The end is inclusive. An empty backup has no data to read.
  if (size === HEAD + TAG) return false;
  try {
    await pipeline(createReadStream(from, { start: HEAD, end: size - TAG - 1 }), decipher, createWriteStream(to, { mode: 0o600 }));
    return true;
  } catch (error) {
    // A full disk has a code. A tag that does not match has none.
    if ((error as NodeJS.ErrnoException).syscall !== undefined) throw error;
    return false;
  }
}

function read(path: string, start: number, length: number): Buffer {
  const file = openSync(path, "r");
  try {
    const bytes = Buffer.alloc(length);
    return bytes.subarray(0, readSync(file, bytes, 0, length, start));
  } finally {
    closeSync(file);
  }
}
