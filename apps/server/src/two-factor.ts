import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** Codes from an authenticator app (RFC 6238), with the settings every app supports. */
const STEP_MS = 30_000;
const DIGITS = 6;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const RECOVERY_CODES = 10;

/** 160 bits, written the way authenticator apps take it. */
export const newSecret = () => letters(randomBytes(32));

/** One letter per byte. 256 is a multiple of 32, so every letter is as likely. */
const letters = (bytes: Buffer) => [...bytes].map((byte) => LETTERS[byte % 32]).join("");

function decode(secret: string): Buffer {
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const letter of secret) {
    value = ((value << 5) | LETTERS.indexOf(letter)) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

export function codeAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", decode(secret)).update(counter).digest();
  const number = mac.readUInt32BE(mac.at(-1)! & 15) & 0x7fffffff;
  return String(number % 10 ** DIGITS).padStart(DIGITS, "0");
}

/**
 * The time step a code belongs to, or undefined if it is wrong. One step either side is allowed, for clocks that
 * are a little off. A step up to `after` was already used, so its code does not work again.
 */
export function stepOf(secret: string, code: string, now: number, after: number): number | undefined {
  if (!/^\d{6}$/.test(code)) return undefined;
  const current = Math.floor(now / STEP_MS);
  return [current, current - 1, current + 1].find(
    (step) => step > after && timingSafeEqual(Buffer.from(codeAt(secret, step)), Buffer.from(code)),
  );
}

/** What the QR code holds. */
export const setupLink = (secret: string, email: string) =>
  `otpauth://totp/${encodeURIComponent(`Tymora:${email}`)}?secret=${secret}&issuer=Tymora`;

/** For a lost phone. Each works once. */
export const newRecoveryCodes = () =>
  Array.from({ length: RECOVERY_CODES }, () => letters(randomBytes(10)).toLowerCase().replace(/^.{5}/, "$&-"));

/** People add spaces and dashes, and leave them out. */
export const cleanCode = (code: string) => code.replace(/[\s-]/g, "").toLowerCase();
