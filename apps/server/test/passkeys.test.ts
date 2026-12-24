import type { FastifyInstance } from "fastify";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "../src/access.js";
import { buildApp } from "../src/app.js";
import { Store } from "../src/store.js";
import { codeAt } from "../src/two-factor.js";

const PASSWORD = "correct horse battery";
const HOST = "kavri.example.com";
const passwordHash = await hashPassword(PASSWORD);
type Headers = Record<string, string>;
let now: number;
let store: Store;
let app: FastifyInstance;
let sam: { id: string; web: Headers };
let kim: { id: string; web: Headers };

const add = (name: string) => {
  const { id } = store.createUser({ name, email: `${name}@example.com`, role: "owner", passwordHash }, now)!;
  return { id, web: { cookie: `kavri_session=${store.signIn(id, now)}` } };
};
beforeEach(async () => {
  now = Date.UTC(2026, 0, 5, 15);
  store = new Store(":memory:");
  app = await buildApp({ store, now: () => now });
  [sam, kim] = [add("sam"), add("kim")];
});
afterEach(async () => {
  await app.close();
  store.close();
});

const call = (method: "GET" | "POST" | "DELETE", url: string, headers: Headers = {}, payload?: object, origin = `https://${HOST}`) =>
  app.inject({ method, url: `/v1${url}`, headers: { host: new URL(origin).host, origin, "sec-fetch-site": "same-origin", ...headers }, ...(payload && { payload }) });
const code = (reply: Awaited<ReturnType<typeof call>>) => [reply.statusCode, reply.json().error?.code];

const sha = (data: string | Buffer) => createHash("sha256").update(data).digest();
const bytes = (data: Buffer) => Buffer.concat([Buffer.from([0x58, data.length]), data]);
const word = (text: string) => Buffer.concat([Buffer.from([0x60 + text.length]), Buffer.from(text)]);

/** A security key in software. `lie` changes what it says about where it is or whether it checked the person. */
function authenticator() {
  const id = randomBytes(16);
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x, y } = publicKey.export({ format: "jwk" });
  let uses = 0;
  interface Lie { origin?: string; site?: string; flags?: number }
  const client = (type: string, challenge: string, { origin = `https://${HOST}` }: Lie) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  const data = (flags: number, { site = HOST }: Lie) => {
    const count = Buffer.alloc(4);
    count.writeUInt32BE(++uses);
    return Buffer.concat([sha(site), Buffer.from([flags]), count]);
  };
  const wrap = (response: object) => ({ id: id.toString("base64url"), rawId: id.toString("base64url"), type: "public-key", clientExtensionResults: {}, response });
  return {
    create(challenge: string, lie: Lie = {}) {
      const key = Buffer.concat([Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21]), bytes(Buffer.from(x!, "base64url")), Buffer.from([0x22]), bytes(Buffer.from(y!, "base64url"))]);
      const auth = Buffer.concat([data(lie.flags ?? 0x45, lie), Buffer.alloc(16), Buffer.from([0, id.length]), id, key]);
      const object = Buffer.concat([Buffer.from([0xa3]), word("fmt"), word("none"), word("attStmt"), Buffer.from([0xa0]), word("authData"), bytes(auth)]);
      return wrap({ clientDataJSON: client("webauthn.create", challenge, lie).toString("base64url"), attestationObject: object.toString("base64url") });
    },
    get(challenge: string, lie: Lie = {}) {
      const auth = data(lie.flags ?? 0x05, lie);
      const json = client("webauthn.get", challenge, lie);
      return wrap({
        clientDataJSON: json.toString("base64url"),
        authenticatorData: auth.toString("base64url"),
        signature: sign("sha256", Buffer.concat([auth, sha(json)]), privateKey).toString("base64url"),
      });
    },
  };
}
type Key = ReturnType<typeof authenticator>;

const begin = (who: { web: Headers }, more: object = {}) => call("POST", "/me/passkeys/options", who.web, { password: PASSWORD, ...more });
async function enroll(who = sam, key: Key = authenticator()) {
  const reply = await call("POST", "/me/passkeys", who.web, { name: "Laptop", credential: key.create((await begin(who)).json().challenge) });
  expect(reply.json()).toMatchObject({ name: "Laptop", site: HOST, usedAt: null });
  return key;
}
const challenge = async () => (await call("POST", "/auth/passkey/options", {}, {})).json().challenge as string;
const signIn = (credential: object, origin?: string) => call("POST", "/auth/passkey", {}, { credential }, origin);

describe("adding a passkey", () => {
  it("takes the password, and a code when two-factor is on", async () => {
    expect(code(await begin(sam, { password: "wrong password!" }))).toEqual([400, "wrong_password"]);
    const secret = store.startAuthenticator(sam.id)!;
    store.confirmAuthenticator(sam.id, codeAt(secret, now / 30_000), now, "x");
    sam.web = { cookie: `kavri_session=${store.signIn(sam.id, now)}` };
    expect(code(await begin(sam))).toEqual([401, "code_needed"]);
    now += 60_000;
    expect((await begin(sam, { code: codeAt(secret, now / 30_000) })).statusCode).toBe(200);
  });

  it("refuses an answer from elsewhere, for someone else, unchecked, used, or late", async () => {
    const key = authenticator();
    const send = async (credential: object, who = sam) => code(await call("POST", "/me/passkeys", who.web, { name: "x", credential }));
    const ask = async () => (await begin(sam)).json().challenge as string;
    const bad = [400, "bad_passkey"];
    expect(await send(key.create(await ask(), { origin: "https://evil.example" }))).toEqual(bad);
    expect(await send(key.create(await ask(), { site: "evil.example" }))).toEqual(bad);
    expect(await send(key.create(await ask(), { flags: 0x41 }))).toEqual(bad);
    expect(await send(key.create(await ask()), kim)).toEqual(bad);
    expect(await send(key.create(randomBytes(32).toString("base64url")))).toEqual(bad);
    const late = await ask();
    now += 6 * 60_000;
    expect(await send(key.create(late))).toEqual(bad);
    expect(store.passkeysOf(sam.id)).toEqual([]);
  });

  it("asks for the kind of key that every device and password manager can use", async () => {
    const { pubKeyCredParams } = (await begin(sam)).json();
    expect(pubKeyCredParams.map(({ alg }: { alg: number }) => alg)).toEqual([-7, -8, -257]);
  });

  it("says when the device did not check the person, or the passkey is not here", async () => {
    const key = await enroll();
    const said = async (credential: object) => (await signIn(credential)).json().error.message as string;
    expect(await said(key.get(await challenge(), { flags: 0x01 }))).toContain("did not check that it was you");
    expect(await said(authenticator().get(await challenge()))).toContain("does not have that passkey");
    expect(await said(key.get("made up"))).toContain("did not work");
    const added = await call("POST", "/me/passkeys", sam.web, { name: "x", credential: authenticator().create((await begin(sam)).json().challenge, { flags: 0x41 }) });
    expect(added.json().error.message).toContain("did not check that it was you");
  });

  it("works only over HTTPS at a name", async () => {
    for (const origin of ["http://kavri.example.com", "https://192.168.1.5", "http://127.0.0.1:4170", "http://[::1]:4170"]) {
      expect(code(await call("POST", "/me/passkeys/options", sam.web, { password: PASSWORD }, origin))).toEqual([400, "no_passkeys_here"]);
    }
    expect((await call("POST", "/auth/passkey/options", {}, {}, "http://localhost:4170")).statusCode).toBe(200);
  });
});

describe("signing in with a passkey", () => {
  it("opens the account of whoever it belongs to", async () => {
    const [sams, kims] = [await enroll(sam), await enroll(kim)];
    for (const [key, name] of [[sams, "sam"], [kims, "kim"]] as const) {
      const reply = await signIn(key.get(await challenge()));
      expect(reply.json().name).toBe(name);
      expect(reply.headers["set-cookie"]).toContain("kavri_session=");
    }
    expect(store.passkeysOf(sam.id)[0]!.usedAt).toBe(now);
    expect(store.passkeysOf(kim.id)).toHaveLength(1);
  });

  it("refuses an answer that was used, forged, made elsewhere, or not checked by the device", async () => {
    const key = await enroll();
    const wrong = [401, "wrong_passkey"];
    const answer = key.get(await challenge());
    expect((await signIn(answer)).statusCode).toBe(200);
    expect(code(await signIn(answer))).toEqual(wrong);
    expect(code(await signIn(key.get(await challenge(), { origin: "https://evil.example" })))).toEqual(wrong);
    expect(code(await signIn(key.get(await challenge(), { site: "evil.example" })))).toEqual(wrong);
    expect(code(await signIn(key.get(await challenge(), { flags: 0x01 })))).toEqual(wrong);
    const forged = { ...authenticator().get(await challenge()), id: answer.id, rawId: answer.rawId };
    expect(code(await signIn(forged))).toEqual(wrong);
    // A question that was asked for adding one does not count for signing in.
    expect(code(await signIn(key.get((await begin(sam)).json().challenge)))).toEqual(wrong);
    expect(code(await signIn(key.get(await challenge()), "https://other.example.com"))).toEqual(wrong);
    expect((await signIn(key.get(await challenge()))).statusCode).toBe(200);
  });

  it("ends with the account, when it is removed, and when a password link is used", async () => {
    const key = await enroll();
    expect(code(await call("DELETE", `/me/passkeys/${store.passkeysOf(sam.id)[0]!.id}`, kim.web))).toEqual([404, "not_found"]);
    await app.inject({ method: "PUT", url: `/v1/people/${sam.id}`, headers: kim.web, payload: { disabled: true } });
    expect(code(await signIn(key.get(await challenge())))).toEqual([403, "account_off"]);
    await app.inject({ method: "PUT", url: `/v1/people/${sam.id}`, headers: kim.web, payload: { disabled: false } });
    expect((await signIn(key.get(await challenge()))).statusCode).toBe(200);

    store.usePasswordLink(store.createPasswordLink(sam.id, now), passwordHash, now);
    expect(code(await signIn(key.get(await challenge())))).toEqual([401, "wrong_passkey"]);
  });
});
