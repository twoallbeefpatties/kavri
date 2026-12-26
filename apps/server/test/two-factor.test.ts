import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { Store } from "../src/store.js";
import { codeAt } from "../src/two-factor.js";

const PASSWORD = "correct horse battery";

let store: Store;
let app: FastifyInstance;
let now: number;

beforeEach(async () => {
  now = Date.UTC(2026, 0, 5, 20);
  store = new Store(":memory:");
  app = await buildApp({ store, now: () => now });
});
afterEach(async () => {
  await app.close();
  store.close();
});

type Reply = Awaited<ReturnType<FastifyInstance["inject"]>>;
const call = (method: "GET" | "POST" | "DELETE", url: string, headers: Record<string, string> = {}, payload?: object): Promise<Reply> =>
  app.inject({ method, url: `/v1${url}`, headers: { host: "127.0.0.1:4170", ...headers }, ...(payload && { payload }) });
const cookieOf = (reply: Reply) => ({ cookie: String(reply.headers["set-cookie"]).split(";")[0]! });
const code = (reply: Reply) => [reply.statusCode, reply.json().error?.code];
const setUp = async () =>
  cookieOf(await call("POST", "/auth/setup", {}, { name: "Zach", email: "zach@example.com", password: PASSWORD }));
const signIn = (email: string, password = PASSWORD) => call("POST", "/auth/sign-in", {}, { email, password });
const invite = async (owner: Record<string, string>) => {
  const { person, link } = (await call("POST", "/people", owner, { name: "Sam", email: "sam@example.com", role: "user" })).json();
  return { id: person.id as string, session: cookieOf(await call("POST", "/auth/join", {}, { token: link, password: PASSWORD })) };
};

describe("two-factor sign-in", () => {
  const turnOn = async (session: Record<string, string>) => {
    const { secret, link } = (await call("POST", "/me/two-factor", session, { password: PASSWORD })).json();
    const reply = await call("POST", "/me/two-factor/confirm", session, { code: codeNow(secret) });
    now += 30_000;
    return { secret, link, codes: reply.json().recoveryCodes as string[] };
  };
  const codeNow = (secret: string) => codeAt(secret, Math.floor(now / 30_000));
  const enter = (code?: string) => call("POST", "/auth/sign-in", {}, { email: "zach@example.com", password: PASSWORD, ...(code && { code }) });

  it("matches the published test values", () => {
    // RFC 6238, for the secret "12345678901234567890". The RFC lists eight digits, and these are the last six.
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    const times = { 59: "287082", 1111111109: "081804", 1111111111: "050471", 1234567890: "005924", 2000000000: "279037", 20000000000: "353130" };
    for (const [seconds, code] of Object.entries(times)) expect(codeAt(secret, Math.floor(Number(seconds) / 30))).toBe(code);
  });

  it("starts only once a code works, and then every sign-in needs one", async () => {
    const zach = await setUp();
    const other = cookieOf(await signIn("zach@example.com"));
    expect(code(await call("POST", "/me/two-factor", zach, { password: "wrong" }))).toEqual([400, "wrong_password"]);
    await call("POST", "/me/two-factor", zach, { password: PASSWORD });
    expect(code(await call("POST", "/me/two-factor/confirm", zach, { code: "000000" }))).toEqual([400, "wrong_code"]);
    expect((await enter()).statusCode).toBe(200);

    const { secret, link, codes } = await turnOn(zach);
    expect(link).toBe(`otpauth://totp/Kavri%3Azach%40example.com?secret=${secret}&issuer=Kavri`);
    expect(new Set(codes).size).toBe(10);
    expect((await call("GET", "/auth", zach)).json().me).toMatchObject({ twoFactor: true, recoveryCodesLeft: 10 });
    expect((await call("GET", "/devices", other)).statusCode).toBe(401);
    expect(code(await enter())).toEqual([401, "code_needed"]);
    expect(code(await enter("123"))).toEqual([401, "wrong_code"]);
    const right = codeNow(secret);
    expect((await enter(` ${right.slice(0, 3)} ${right.slice(3)} `)).statusCode).toBe(200);
    // Someone who saw it being typed cannot use it again.
    expect(code(await enter(right))).toEqual([401, "wrong_code"]);
    expect(code(await call("POST", "/me/two-factor", zach, { password: PASSWORD }))).toEqual([409, "already_on"]);
  });

  it("does not say whether two-factor is on until the password is right", async () => {
    await turnOn(await setUp());
    expect(code(await signIn("zach@example.com", "wrong"))).toEqual([401, "wrong_password"]);
  });

  it("limits wrong codes, even with the right password every time", async () => {
    await turnOn(await setUp());
    for (let i = 0; i < 10; i++) expect(code(await enter("000000"))).toEqual([401, "wrong_code"]);
    expect(code(await enter("000000"))).toEqual([429, "too_many_tries"]);
  });

  it("takes each recovery code once, and new ones replace them", async () => {
    const zach = await setUp();
    const { secret, codes } = await turnOn(zach);
    expect((await enter(codes[0]!.toUpperCase())).statusCode).toBe(200);
    expect(code(await enter(codes[0]))).toEqual([401, "wrong_code"]);
    const session = cookieOf(await enter(codes[1]));
    const fresh = (await call("POST", "/me/two-factor/recovery-codes", session, { password: PASSWORD, code: codeNow(secret) })).json().recoveryCodes;
    expect(code(await enter(codes[2]))).toEqual([401, "wrong_code"]);
    expect((await enter(fresh[0])).statusCode).toBe(200);
  });

  it("is needed to turn it off, and to use a password link", async () => {
    const zach = await setUp();
    const { secret, codes } = await turnOn(zach);
    const link = store.createPasswordLink(store.users()[0]!.id, now);
    expect((await call("POST", "/auth/link", {}, { token: link })).json().twoFactor).toBe(true);
    expect(code(await call("POST", "/auth/join", {}, { token: link, password: PASSWORD }))).toEqual([401, "code_needed"]);
    const joined = cookieOf(await call("POST", "/auth/join", {}, { token: link, password: PASSWORD, code: codes[0] }));
    expect(code(await call("POST", "/me/two-factor/off", joined, { password: PASSWORD, code: "000000" }))).toEqual([401, "wrong_code"]);
    expect((await call("POST", "/me/two-factor/off", joined, { password: PASSWORD, code: codeNow(secret) })).statusCode).toBe(200);
    expect((await enter()).statusCode).toBe(200);
  });

  it("is needed to change the password", async () => {
    const zach = await setUp();
    const next = "a much better password";
    const change = (more: object = {}) => call("POST", "/me/password", zach, { current: PASSWORD, password: next, ...more });
    const { secret } = await turnOn(zach);
    expect(code(await change())).toEqual([401, "code_needed"]);
    expect(code(await change({ code: "000000" }))).toEqual([401, "wrong_code"]);
    // A wrong password says nothing about the code, and does not use it up.
    expect(code(await change({ current: "wrong", code: codeNow(secret) }))).toEqual([400, "wrong_password"]);
    // None of these changed it.
    expect(code(await enter())).toEqual([401, "code_needed"]);
    expect((await change({ code: codeNow(secret) })).statusCode).toBe(200);
    expect(code(await signIn("zach@example.com"))).toEqual([401, "wrong_password"]);
    expect(code(await signIn("zach@example.com", next))).toEqual([401, "code_needed"]);
  });

  it("can be turned off for someone else only by an owner", async () => {
    const zach = await setUp();
    const sam = await invite(zach);
    await turnOn(sam.session);
    const id = store.users().find((user) => user.name === "Zach")!.id;
    expect(code(await call("DELETE", `/people/${id}/two-factor`, sam.session))).toEqual([403, "not_allowed"]);
    expect(code(await call("DELETE", `/people/${id}/two-factor`, zach))).toEqual([409, "yourself"]);
    expect((await call("DELETE", `/people/${sam.id}/two-factor`, zach)).json().twoFactor).toBe(false);
    expect((await signIn("sam@example.com")).statusCode).toBe(200);
  });
});
