import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, scryptSync } from "node:crypto";

/** The key is missing, or it is not the one that the secrets in the database were encrypted with. */
export class WrongKey extends Error {}

/** Where the key can come from. */
export interface Keys {
  /** The one the person who runs the server chose. */
  key?: string | undefined;
  /** One that the server made itself, before there was a key of the person's own. */
  made?: string | undefined;
  /** Makes one and keeps it. Only asked for when nothing is encrypted yet, so it can never take the place of a lost one. */
  make?: (() => string) | undefined;
  /** Whether `key` may take the place of `made`. A command beside a running server would leave that with the old one. */
  change?: boolean | undefined;
}

const MARK = "sealed1:";
const PROOF = "Kavri";

/**
 * Encrypts the few things in the database that the server has to be able to read again, unlike passwords and tokens:
 * authenticator keys, GitHub tokens, and calendar addresses. AES-256-GCM, each tied to what it is and whose.
 */
export class Secrets {
  readonly #key: Buffer;
  readonly #salt: Buffer;

  constructor(key: string, salt = randomBytes(16)) {
    this.#salt = salt;
    // A random key is as good as it gets. A phrase that someone thought of is made slow to guess.
    this.#key = /^[0-9a-f]{64}$/i.test(key)
      ? Buffer.from(hkdfSync("sha256", Buffer.from(key, "hex"), salt, "kavri secrets", 32))
      : scryptSync(key.normalize("NFKC"), salt, 32, { N: 131_072, r: 8, p: 1, maxmem: 256 * 131_072 * 8 });
  }

  /** What is kept beside the secrets, to tell the right key from a wrong one. It holds neither. */
  lock(): string {
    return `${this.#salt.toString("base64")}.${this.seal(PROOF, "lock")}`;
  }

  /** Returns undefined if the key does not fit. */
  static open(key: string, lock: string): Secrets | undefined {
    const [salt = "", proof = ""] = lock.split(".");
    const secrets = new Secrets(key, Buffer.from(salt, "base64"));
    try {
      return secrets.open(proof, "lock") === PROOF ? secrets : undefined;
    } catch {
      return undefined;
    }
  }

  /** @param about what it is and whose, so it cannot be moved to another place or person */
  seal(secret: string, about: string): string {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, nonce).setAAD(Buffer.from(about));
    const data = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
    return MARK + Buffer.concat([nonce, data, cipher.getAuthTag()]).toString("base64");
  }

  open(sealed: string, about: string): string {
    // Also a plain one is refused: all of them were encrypted when the database was opened.
    if (!isSealed(sealed)) throw new Error("A secret in the database is not encrypted");
    const bytes = Buffer.from(sealed.slice(MARK.length), "base64");
    const decipher = createDecipheriv("aes-256-gcm", this.#key, bytes.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(about));
    decipher.setAuthTag(bytes.subarray(-16));
    return decipher.update(bytes.subarray(12, -16), undefined, "utf8") + decipher.final("utf8");
  }
}

export const isSealed = (text: string) => text.startsWith(MARK);
