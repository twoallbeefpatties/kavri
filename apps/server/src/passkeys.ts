import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { FastifyRequest } from "fastify";
import { isIP } from "node:net";
import type { Passkey, Store } from "./store.js";

/**
 * ES256, EdDSA, and RS256, the first being what every device can do. The library's own list starts with ML-DSA on newer
 * versions of Node, and Proton Pass saved such passkeys in a way that it could not sign in with afterwards.
 */
const KINDS = [-7, -8, -257];
const LASTS_MS = 5 * 60_000;
const MOST_OPEN = 10_000;

/** Why an answer was not taken. The message is for the log, and `code` says what the person can do about it. */
export class PasskeyRefused extends Error {
  readonly code: "unknown" | "unchecked" | "wrong";

  constructor(code: PasskeyRefused["code"], reason: string) {
    super(reason);
    this.code = code;
  }
}

const refused = (error: unknown) =>
  error instanceof PasskeyRefused ? error : new PasskeyRefused("wrong", error instanceof Error ? error.message.slice(0, 200) : "unknown");
const unchecked = () => new PasskeyRefused("unchecked", "the device did not say that it checked the person");

/** Where the page that asks was opened. Undefined where browsers do not allow passkeys: plain HTTP, and addresses without a name. */
export function siteOf(request: FastifyRequest): { origin: string; name: string } | undefined {
  try {
    const { origin, host, hostname, protocol } = new URL(request.headers.origin ?? "");
    // Browsers set the origin themselves, and Traefik passes the host on.
    if (host !== request.headers.host || isIP(hostname.replace(/^\[|\]$/g, "")) !== 0) return undefined;
    return protocol === "https:" || hostname === "localhost" || hostname.endsWith(".localhost") ? { origin, name: hostname } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Signing in with a fingerprint, face, or PIN in place of a password and a code. The device always checks the person,
 * so a passkey is two factors by itself. It belongs to one web address, which the browser checks, so another site cannot ask for it.
 */
export class Passkeys {
  readonly #store: Store;
  /** Questions that wait for an answer, each used once. The person is null while signing in. */
  readonly #open = new Map<string, { person: string | null; until: number }>();

  constructor(store: Store) {
    this.#store = store;
  }

  async toAdd(person: { id: string; email: string; name: string }, site: { name: string }, now: number) {
    const options = await generateRegistrationOptions({
      rpName: "Kavri",
      rpID: site.name,
      userID: new TextEncoder().encode(person.id),
      userName: person.email,
      userDisplayName: person.name,
      attestationType: "none",
      supportedAlgorithmIDs: KINDS,
      excludeCredentials: this.#store.passkeysOf(person.id).filter(({ site: at }) => at === site.name).map(({ id }) => ({ id })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    this.#ask(options.challenge, person.id, now);
    return options;
  }

  /** Throws PasskeyRefused if the answer is not right. */
  /** `noted` is saved together with the passkey, or neither is. */
  async add(person: string, name: string, response: RegistrationResponseJSON, site: { origin: string; name: string }, now: number, noted: (saved: Passkey) => void): Promise<Passkey> {
    try {
      const { verified, registrationInfo } = await verifyRegistrationResponse({
        response,
        expectedChallenge: (challenge) => this.#answered(challenge, person, now),
        expectedOrigin: site.origin,
        expectedRPID: site.name,
        supportedAlgorithmIDs: KINDS,
        // Checked below, to be able to say that this is what was wrong.
        requireUserVerification: false,
      });
      if (!verified) throw new PasskeyRefused("wrong", "the attestation is wrong");
      if (!registrationInfo.userVerified) throw unchecked();
      const { id, publicKey, counter } = registrationInfo.credential;
      return this.#store.together(() => {
        const saved = this.#store.addPasskey(person, { id, publicKey, counter, site: site.name, name }, now);
        noted(saved);
        return saved;
      });
    } catch (error) {
      throw refused(error);
    }
  }

  async toSignIn(site: { name: string }, now: number) {
    // The browser offers whichever ones it has, so nobody learns here who has an account.
    const options = await generateAuthenticationOptions({ rpID: site.name, userVerification: "required" });
    this.#ask(options.challenge, null, now);
    return options;
  }

  /** Whose passkey it is. Throws PasskeyRefused if the answer is not right. */
  async signIn(response: AuthenticationResponseJSON, site: { origin: string; name: string }, now: number): Promise<string> {
    const saved = this.#store.passkey(String(response.id));
    if (!saved || saved.site !== site.name) throw new PasskeyRefused("unknown", "no such passkey is saved for this address");
    try {
      const { verified, authenticationInfo } = await verifyAuthenticationResponse({
        response,
        expectedChallenge: (challenge) => this.#answered(challenge, null, now),
        expectedOrigin: site.origin,
        expectedRPID: saved.site,
        credential: { id: saved.id, publicKey: saved.publicKey, counter: saved.counter },
        // Checked below, to be able to say that this is what was wrong.
        requireUserVerification: false,
      });
      if (!verified) throw new PasskeyRefused("wrong", "the signature is wrong");
      if (!authenticationInfo.userVerified) throw unchecked();
      this.#store.usedPasskey(saved.id, authenticationInfo.newCounter, now);
      return saved.person;
    } catch (error) {
      throw refused(error);
    }
  }

  #ask(challenge: string, person: string | null, now: number) {
    for (const [old, { until }] of this.#open) if (until <= now) this.#open.delete(old);
    // Anyone can ask to sign in, so the oldest go first when there are too many.
    if (this.#open.size >= MOST_OPEN) this.#open.delete(this.#open.keys().next().value!);
    this.#open.set(challenge, { person, until: now + LASTS_MS });
  }

  #answered(challenge: string, person: string | null, now: number): boolean {
    const asked = this.#open.get(challenge);
    this.#open.delete(challenge);
    // Said here, since the library's own message would put the challenge in the log.
    if (!asked || asked.person !== person || asked.until <= now) throw new PasskeyRefused("wrong", "the challenge was used, too old, or not for this");
    return true;
  }
}
