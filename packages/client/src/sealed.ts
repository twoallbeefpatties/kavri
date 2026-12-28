import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, type KeyObject } from "node:crypto";

export interface Pair {
  id: string;
  publicKey: string;
  privateKey: string;
}

/** Everything that can be read with the private key can be written with the public one alone. */
export function newPair(): Pair {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return { id: randomBytes(8).toString("hex"), publicKey: exported(publicKey), privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url") };
}

const exported = (key: KeyObject) => key.export({ type: "spki", format: "der" }).toString("base64url");
const publicFrom = (text: string) => createPublicKey({ key: Buffer.from(text, "base64url"), type: "spki", format: "der" });

/** A key for this one text: X25519 with a pair made only for it, then HKDF. */
const keyFrom = (secret: Buffer, sender: string, receiver: string) => Buffer.from(hkdfSync("sha256", secret, "", `kavri queue ${sender} ${receiver}`, 32));

/** AES-256-GCM. @param about what the text is, so one file cannot be given for another */
export function sealFor(publicKey: string, text: string, about: string): string {
  const once = generateKeyPairSync("x25519");
  const from = exported(once.publicKey);
  const key = keyFrom(diffieHellman({ privateKey: once.privateKey, publicKey: publicFrom(publicKey) }), from, publicKey);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce).setAAD(Buffer.from(about));
  const data = Buffer.concat([nonce, cipher.update(text, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return `${from}.${data.toString("base64url")}`;
}

/** Returns undefined if it was changed or is not for this key. */
export function openWith(privateKey: string, sealed: string, about: string): string | undefined {
  try {
    const [from = "", data = ""] = sealed.split(".");
    const own = createPrivateKey({ key: Buffer.from(privateKey, "base64url"), type: "pkcs8", format: "der" });
    const key = keyFrom(diffieHellman({ privateKey: own, publicKey: publicFrom(from) }), from, exported(createPublicKey(own)));
    const bytes = Buffer.from(data, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(about));
    decipher.setAuthTag(bytes.subarray(-16));
    return decipher.update(bytes.subarray(12, -16), undefined, "utf8") + decipher.final("utf8");
  } catch {
    return undefined;
  }
}
