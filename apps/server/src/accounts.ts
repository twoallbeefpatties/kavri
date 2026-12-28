import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  BusyError,
  checkPassword,
  cleanEmail,
  hashPassword,
  isEmail,
  mayManage,
  permissionsOf,
  ROLES,
  Throttle,
  type Role,
} from "./access.js";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import type { FieldChange, NewEvent } from "./audit.js";
import { Pairing } from "./pairing.js";
import { PasskeyRefused, Passkeys, siteOf } from "./passkeys.js";
import { GitHubError, type GitHub } from "./github.js";
import { CalendarError, calendarUrl, type Calendars } from "./calendar.js";
import { ApiError, cookie, errorBody, isLocalAddress, readCookie, text } from "./http.js";
import { MAX_IDLE_MINUTES, SIGN_IN_MS, type PersonAction, type Store, type User } from "./store.js";
import { setupLink } from "./two-factor.js";

const signedIn = [{ signIn: [] }];
const time = { type: "integer" };
const name = { ...text(100), pattern: "\\S", description: "Shown to other people on this server" };
const email = { ...text(254), description: "Used to sign in. Kavri does not send email" };
const newPassword = { type: "string", minLength: 12, maxLength: 200 };
const oldPassword = text(200);
const code = { ...text(40), description: "From the authenticator app, or a recovery code" };
const recoveryCodes = { type: "array", items: { type: "string" }, description: "Shown only once. Each works once in place of the app" };
const idParams = { type: "object", required: ["id"], properties: { id: text(100) } };

const me = {
  type: "object",
  properties: {
    id: { type: "string" },
    name,
    email,
    role: { type: "string" },
    permissions: { type: "array", items: { type: "string" } },
    idleMinutes: { type: "integer", description: "A recorded session ends after this long without activity" },
    awayMinutes: { type: "integer", description: "This long away from the computer ends it too" },
    keepActivityDays: { type: "integer", nullable: true, description: "Recorded activity older than this is deleted for good. Null keeps it" },
    twoFactor: { type: "boolean", description: "Signing in takes a code too" },
    release: { type: "string", nullable: true, description: "Which release the server is. Null when it was built from source" },
    needsTwoFactor: { type: "boolean", description: "The server requires it, so nothing else works until it is on" },
    calendar: {
      type: "object",
      nullable: true,
      description: "The calendar whose meetings are offered for gaps. Its address is never shown again",
      properties: { host: { type: "string" }, titles: { type: "boolean", description: "Whether names of meetings are shown" } },
    },
    github: {
      type: "object",
      nullable: true,
      description: "The GitHub account whose merged pull requests are shown. Its token is never shown again",
      properties: { login: { type: "string" } },
    },
    recoveryCodesLeft: { type: "integer" },
  },
};
const person = {
  type: "object",
  properties: {
    id: { type: "string" },
    name,
    email,
    role: { type: "string" },
    status: { type: "string", enum: ["invited", "active", "disabled"] },
    twoFactor: { type: "boolean" },
    createdAt: time,
    mayChange: { type: "boolean", description: "Whether you may change this account. Never your own, and only an owner may change owners and admins" },
  },
};
const passkey = {
  type: "object",
  properties: {
    id: { type: "string" },
    name,
    site: { type: "string", description: "The web address it works at" },
    createdAt: time,
    usedAt: { ...time, nullable: true },
  },
};
/** The browser makes these, and newer ones may add to them. */
const fromBrowser = { type: "object", required: ["id", "response"], additionalProperties: true, properties: { id: text(2000) }, description: "What the browser answered, as JSON" };
const forBrowser = { type: "object", additionalProperties: true, description: "Goes to the browser as it is" };
const personChange = {
  type: "object",
  properties: {
    id: { type: "integer" },
    at: time,
    byId: { type: "string", description: "Empty for the command line" },
    byName: { type: "string" },
    personId: { type: "string" },
    personName: { type: "string", description: "As it was then" },
    action: { type: "string" },
    detail: { type: "string", description: "Such as the new role, or the name of a device" },
  },
};
const device = {
  type: "object",
  properties: {
    id: { type: "string" },
    name,
    createdAt: time,
    lastSeenAt: { ...time, nullable: true, description: "Null until it first connects" },
  },
};
/** Only for the person it belongs to, since it tells when they work. */
const ownDevice = {
  type: "object",
  properties: {
    ...device.properties,
    lastRecordedAt: { ...time, nullable: true, description: "Null if it recorded nothing in the last two months" },
    agent: {
      type: "object",
      nullable: true,
      description: "Set for an AI agent",
      properties: { id: { type: "string" }, forPerson: { type: "boolean" }, expiresAt: time },
    },
    regular: { type: "boolean", description: "It recorded on at least 4 days of the two weeks before that" },
  },
};
const body = (properties: Record<string, object>, optional: string[] = []) => ({
  type: "object",
  required: Object.keys(properties).filter((key) => !optional.includes(key)),
  additionalProperties: false,
  properties,
});
const list = (key: string, items: object) => ({ type: "object", properties: { [key]: { type: "array", items } } });

interface Options {
  store: Store;
  now: () => number;
  requireCaller: (api: FastifyInstance) => void;
  calendars: Calendars;
  github: GitHub;
  release: string | undefined;
}

/** Accounts, devices, and people. */
export async function addAccountRoutes(api: FastifyInstance, { store, now, requireCaller, calendars, github, release }: Options) {
  const throttle = new Throttle();
  /** For emails that have no account. Apart, so that no flood of them can push out the tries at a real one. */
  const strangers = new Throttle();
  const passkeys = new Passkeys(store);
  const pairing = new Pairing();
  /** The log says why, or nobody could find out what a device or password manager does differently. */
  const orRefuse = async <T>(request: FastifyRequest, status: number, code: string, message: string, work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (error) {
      if (!(error instanceof PasskeyRefused)) throw error;
      request.log.warn({ reason: error.message }, "A passkey was refused");
      if (error.code === "unknown") throw new ApiError(status, code, "Kavri does not have that passkey. Sign in with your password, remove it from your device or password manager, then add it again under My profile.");
      if (error.code === "unchecked") {
        throw new ApiError(status, code, "Your device or password manager did not check that it was you. Turn on its PIN, fingerprint, or password check for passkeys, or use another one.");
      }
      throw new ApiError(status, code, message);
    }
  };
  const needSite = (request: FastifyRequest) => {
    const site = siteOf(request);
    if (!site) throw new ApiError(400, "no_passkeys_here", "Passkeys need Kavri to be opened over HTTPS, at a name and not a number.");
    return site;
  };
  const describe = (user: User) => ({
    ...user,
    permissions: permissionsOf(user.role),
    idleMinutes: store.limit("idle_times", user.id),
    awayMinutes: store.limit("away_limits", user.id),
    keepActivityDays: store.keepActivityDays(user.id),
    release: release ?? null,
    needsTwoFactor: !user.twoFactor && store.settings().requireTwoFactor,
    calendar: store.calendarName(user.id),
    github: ((login) => (login === undefined ? null : { login }))(store.github(user.id)?.login),
    recoveryCodesLeft: store.recoveryCodesLeft(user.id),
  });

  /** Something a person did to their own account. Never holds a time they worked, an email, a code, or a token. */
  const noteOwn = (id: string, action: string, detail = "", area: NewEvent["area"] = "account") => {
    store.audit.add({ by: id, area, action, person: { id, name: store.user(id)?.name ?? "" }, detail }, now());
  };
  /**
   * A try that failed, for an account that exists. A wrong email is not noted, since people type passwords there by
   * mistake. Nothing is noted once the tries are used up, so nobody can fill the log.
   */
  const noteFailed = (user: Pick<User, "id" | "name">, key: string, detail: string) => {
    store.audit.add({ area: "account", action: "sign_in_failed", person: user, detail: throttle.isFull(key) ? `${detail}, locked for 15 minutes` : detail }, now());
  };

  const begin = (request: FastifyRequest, reply: FastifyReply, user: User, how: string) => {
    const old = readCookie(request);
    const previous = old && store.callerForSignIn(old, now())?.caller.signIn;
    if (previous) store.signOut(previous);
    const token = store.together(() => {
      noteOwn(user.id, "signed_in", how);
      return store.signIn(user.id, now());
    });
    reply.header("set-cookie", cookie(request, token, SIGN_IN_MS));
    return describe(user);
  };

  /** Counts wrong tries against one account, whoever makes them. */
  const check = async (key: string, password: string, saved: string | null, tries = throttle) => {
    if (!tries.allow(key, now())) {
      throw new ApiError(429, "too_many_tries", "Too many wrong passwords. Wait 15 minutes, then try again.");
    }
    const right = await whenFree(checkPassword(password, saved)).catch((error: unknown) => {
      // Nothing was checked, so a busy server must not lock anyone out.
      tries.giveBack(key);
      throw error;
    });
    if (right) tries.clear(key);
    return right;
  };

  /** Does nothing for someone without two-factor. Wrong codes are counted apart from wrong passwords. */
  const checkCode = (user: User, code: string | undefined) => {
    if (!user.twoFactor) return;
    if (code === undefined) throw new ApiError(401, "code_needed", "Enter the code from your authenticator app.");
    const key = `code:${user.id}`;
    if (!throttle.allow(key, now())) {
      throw new ApiError(429, "too_many_tries", "Too many wrong codes. Wait 15 minutes, then try again.");
    }
    if (!store.useCode(user.id, code, now())) {
      noteFailed(user, key, "wrong code");
      throw new ApiError(401, "wrong_code", "That code did not work. Each works once, so wait for the next one, then try again.");
    }
    throttle.clear(key);
  };

  // --- Before signing in

  api.get(
    "/auth",
    {
      schema: {
        summary: "Who is signed in, and whether the server still needs its first account",
        response: {
          200: {
            type: "object",
            properties: {
              needsSetup: { type: "boolean" },
              canSetUp: { type: "boolean", description: "The first account can be made from this address" },
              me,
            },
          },
        },
      },
    },
    (request) => {
      const token = readCookie(request);
      const userId = token && store.callerForSignIn(token, now())?.caller.userId;
      const user = userId ? store.user(userId) : undefined;
      return { needsSetup: !store.hasUsers(), canSetUp: isLocalAddress(request), ...(user && { me: describe(user) }) };
    },
  );

  api.post<{ Body: { name: string; email: string; password: string } }>(
    "/auth/setup",
    {
      schema: {
        summary: "Make the first account, which owns the server and everything recorded so far",
        body: body({ name, email, password: newPassword }),
        response: { 200: me, "4xx": errorBody },
      },
    },
    async (request, reply) => {
      const { name, email, password } = request.body;
      if (!isLocalAddress(request)) {
        throw new ApiError(
          403,
          "not_local",
          "Make the first account on the server's own computer, or run 'user add <email>' there.",
        );
      }
      const taken = new ApiError(409, "already_set_up", "This server already has an owner. Sign in instead.");
      if (store.hasUsers()) throw taken;
      checkEmail(email);
      const passwordHash = await whenFree(hashPassword(password));
      // Someone else may have finished first while the password was being hashed.
      if (store.hasUsers()) throw taken;
      const user = store.together(() => {
        const user = store.createUser({ name: name.trim(), email, role: "owner", passwordHash }, now());
        if (!user) throw taken;
        store.audit.add({ by: user.id, area: "people", action: "added", person: user, detail: "owner" }, now());
        return user;
      });
      return begin(request, reply, user, "password");
    },
  );

  api.post<{ Body: { email: string; password: string; code?: string } }>(
    "/auth/sign-in",
    {
      schema: {
        summary: "Sign in",
        description: "With two-factor on, the error `code_needed` means the password is right and a code is needed too.",
        body: body({ email, password: oldPassword, code }, ["code"]),
        response: { 200: me, "4xx": errorBody },
      },
    },
    async (request, reply) => {
      const { email, password } = request.body;
      const found = store.userByEmail(email);
      const key = `email:${cleanEmail(email)}`;
      const right = await check(key, password, found?.passwordHash ?? null, found ? throttle : strangers);
      if (found && !right) noteFailed(found, key, "wrong password");
      if (!found || !right) throw new ApiError(401, "wrong_password", "That email and password do not match.");
      // Read again, since the account may have changed during the check.
      const user = store.user(found.id);
      if (user?.status !== "active") {
        // The right password clears its tries, so these are counted apart, or they could fill the log.
        if (throttle.allow(`off:${found.id}`, now())) noteFailed(found, key, "account is turned off");
        throw new ApiError(403, "account_off", "This account is turned off. Ask an owner.");
      }
      checkCode(user, request.body.code);
      return begin(request, reply, user, "password");
    },
  );

  api.post(
    "/auth/passkey/options",
    { schema: { summary: "Start signing in with a passkey", response: { 200: forBrowser, "4xx": errorBody } } },
    (request) => passkeys.toSignIn(needSite(request), now()),
  );

  api.post<{ Body: { credential: AuthenticationResponseJSON } }>(
    "/auth/passkey",
    {
      schema: {
        summary: "Sign in with a passkey, without a password or code",
        description: "The device has to check the person, by fingerprint, face, or PIN, so this counts as two factors.",
        body: body({ credential: fromBrowser }),
        response: { 200: me, "4xx": errorBody },
      },
    },
    async (request, reply) => {
      const wrong = [401, "wrong_passkey", "That passkey did not work. Try again, or sign in with your password."] as const;
      const user = store.user(await orRefuse(request, ...wrong, passkeys.signIn(request.body.credential, needSite(request), now())));
      if (!user) throw new ApiError(...wrong);
      if (user.status !== "active") throw new ApiError(403, "account_off", "This account is turned off. Ask an owner.");
      return begin(request, reply, user, "passkey");
    },
  );

  api.post<{ Body: { name: string } }>(
    "/auth/requests",
    {
      schema: {
        summary: "Ask to connect a new device",
        description:
          "Open `/#connect=` with the code in a browser, where the person signs in, compares the code, and allows it. Ask for the token with the secret meanwhile. Both end after 10 minutes. Never show or log the secret.",
        body: body({ name }),
        response: { 200: body({ secret: { type: "string" }, code: { type: "string" }, expiresAt: time }), "4xx": errorBody },
      },
    },
    (request) => pairing.ask(request.body.name.trim(), now()),
  );

  api.post<{ Body: { secret: string } }>(
    "/auth/requests/token",
    {
      schema: {
        summary: "Get the token of a device that was allowed",
        description: "Ask every few seconds until the status is no longer `waiting`. The token is given once.",
        body: body({ secret: text(200) }),
        response: {
          200: body({ status: { type: "string", enum: ["waiting", "refused", "allowed"] }, name, token: { type: "string" } }, ["name", "token"]),
          "4xx": errorBody,
        },
      },
    },
    (request) => {
      const found = pairing.take(request.body.secret, now());
      if (found === "waiting" || found === "refused") return { status: found };
      // The account may have been turned off or removed since.
      if (found === "gone" || store.user(found.person)?.status !== "active") {
        throw new ApiError(401, "request_ended", "This request was already used or has ended. Start again on the device.");
      }
      const { token } = store.together(() => {
        noteOwn(found.person, "device_added", found.name, "devices");
        return store.createDevice(found.name, found.person, null, now());
      });
      return { status: "allowed", name: found.name, token };
    },
  );

  api.post<{ Body: { token: string } }>(
    "/auth/link",
    {
      schema: {
        summary: "Who a password link is for",
        body: body({ token: text(200) }),
        response: { 200: body({ name, email, twoFactor: { type: "boolean", description: "Using the link takes a code too" } }), "4xx": errorBody },
      },
    },
    (request) => store.userForLink(request.body.token, now()) ?? badLink(),
  );

  api.post<{ Body: { token: string; password: string; code?: string } }>(
    "/auth/join",
    {
      schema: {
        summary: "Use a password link to choose a password, and sign in",
        body: body({ token: text(200), password: newPassword, code }, ["code"]),
        response: { 200: me, "4xx": errorBody },
      },
    },
    async (request, reply) => {
      const { token, password } = request.body;
      if (!store.userForLink(token, now())) badLink();
      const passwordHash = await whenFree(hashPassword(password));
      // Last, so a code is not used up for nothing.
      checkCode(store.userForLink(token, now()) ?? badLink(), request.body.code);
      const id = store.together(() => {
        const used = store.usePasswordLink(token, passwordHash, now())?.id;
        if (used) noteOwn(used, "password_changed", "with a link");
        return used;
      });
      return begin(request, reply, (id && store.user(id)) || badLink(), "password link");
    },
  );

  // --- Signed in. Device tokens do not work here, so a stolen one cannot make more devices or people.

  await api.register(async (own) => {
    requireCaller(own);
    own.addHook("onRequest", async (request) => {
      if (!request.caller.signIn) throw new ApiError(403, "sign_in_needed", "A device cannot do this. Sign in to the web app.");
    });
    const userId = (request: FastifyRequest) => request.caller.userId!;

    const confirmPassword = async (request: FastifyRequest, password: string) => {
      const user = store.userByEmail(store.user(userId(request))!.email)!;
      const key = `user:${user.id}`;
      if (await check(key, password, user.passwordHash)) return user;
      noteFailed(user, key, "wrong password while signed in");
      throw new ApiError(400, "wrong_password", "Your current password is not right.");
    };

    own.post(
      "/auth/sign-out",
      { config: { beforeTwoFactor: true }, schema: { summary: "Sign out this browser", security: signedIn, response: { 200: body({}), "4xx": errorBody } } },
      (request, reply) => {
        store.together(() => {
          store.signOut(request.caller.signIn!);
          noteOwn(userId(request), "signed_out");
        });
        reply.header("set-cookie", cookie(request, "", 0));
        return {};
      },
    );

    own.put<{ Body: { name?: string; idleMinutes?: number; awayMinutes?: number; keepActivityDays?: number | null } }>(
      "/me",
      {
        schema: {
          summary: "Change your name, when a recorded session ends, or how long recorded activity is kept",
          security: signedIn,
          body: {
            ...body(
              {
                name,
                idleMinutes: { type: "integer", minimum: 5, maximum: MAX_IDLE_MINUTES, description: "Counts for time recorded from now on" },
                awayMinutes: { type: "integer", minimum: 3, maximum: MAX_IDLE_MINUTES, description: "Counts for time recorded from now on" },
                keepActivityDays: {
                  type: "integer",
                  nullable: true,
                  minimum: 7,
                  maximum: 3650,
                  description: "Older recorded activity is deleted for good, once its time was accepted or deleted. Null keeps it",
                },
              },
              ["name", "idleMinutes", "awayMinutes", "keepActivityDays"],
            ),
            minProperties: 1,
          },
          response: { 200: me, "4xx": errorBody },
        },
      },
      (request) => {
        const { name, idleMinutes, awayMinutes, keepActivityDays } = request.body;
        const before = store.user(userId(request))!;
        if (name !== undefined && name.trim() !== before.name) {
          store.together(() => {
            store.renameUser(before.id, name.trim());
            store.notePersonChange(before.id, { id: before.id, name: name.trim() }, "name", before.name, now());
          });
        }
        if (idleMinutes !== undefined) store.setLimit("idle_times", userId(request), idleMinutes, now());
        if (awayMinutes !== undefined) store.setLimit("away_limits", userId(request), awayMinutes, now());
        if (keepActivityDays !== undefined) store.setKeepActivityDays(userId(request), keepActivityDays);
        return describe(store.user(userId(request))!);
      },
    );

    own.post<{ Body: { current: string; password: string; code?: string } }>(
      "/me/password",
      {
        schema: {
          summary: "Change your password, and sign out everywhere else",
          security: signedIn,
          body: body({ current: oldPassword, password: newPassword, code }, ["code"]),
          response: { 200: body({}), "4xx": errorBody },
        },
      },
      async (request) => {
        const user = await confirmPassword(request, request.body.current);
        checkCode(user, request.body.code);
        const passwordHash = await whenFree(hashPassword(request.body.password));
        store.together(() => {
          store.setPassword(user.id, passwordHash, request.caller.signIn);
          noteOwn(user.id, "password_changed");
        });
        return {};
      },
    );

    own.get(
      "/me/passkeys",
      { schema: { summary: "Your passkeys", security: signedIn, response: { 200: list("passkeys", passkey), "4xx": errorBody } } },
      (request) => ({ passkeys: store.passkeysOf(userId(request)) }),
    );

    own.post<{ Body: { password: string; code?: string } }>(
      "/me/passkeys/options",
      {
        schema: {
          summary: "Start adding a passkey",
          security: signedIn,
          body: body({ password: oldPassword, code }, ["code"]),
          response: { 200: forBrowser, "4xx": errorBody },
        },
      },
      async (request) => {
        const site = needSite(request);
        // Someone at an open browser must not be able to give themselves a way back in.
        const user = await confirmPassword(request, request.body.password);
        checkCode(user, request.body.code);
        return passkeys.toAdd(user, site, now());
      },
    );

    own.post<{ Body: { name: string; credential: RegistrationResponseJSON } }>(
      "/me/passkeys",
      {
        schema: {
          summary: "Add the passkey that the browser made",
          security: signedIn,
          body: body({ name, credential: fromBrowser }),
          response: { 200: passkey, "4xx": errorBody },
        },
      },
      async (request) => {
        const added = passkeys.add(userId(request), request.body.name.trim(), request.body.credential, needSite(request), now(), ({ name }) => noteOwn(userId(request), "passkey_added", name));
        return orRefuse(request, 400, "bad_passkey", "That passkey could not be added. If your device or password manager saved it, remove it there, then start again.", added);
      },
    );

    own.delete<{ Params: { id: string } }>(
      "/me/passkeys/:id",
      {
        schema: {
          summary: "Remove a passkey",
          security: signedIn,
          params: { type: "object", required: ["id"], properties: { id: text(2000) } },
          response: { 200: body({}), "4xx": errorBody },
        },
      },
      (request) => {
        store.together(() => {
          const name = store.passkeysOf(userId(request)).find(({ id }) => id === request.params.id)?.name ?? "";
          if (!store.removePasskey(userId(request), request.params.id)) throw new ApiError(404, "not_found", "You have no such passkey.");
          noteOwn(userId(request), "passkey_removed", name);
        });
        return {};
      },
    );

    own.post<{ Body: { password: string } }>(
      "/me/two-factor",
      {
        config: { beforeTwoFactor: true },
        schema: {
          summary: "Start setting up an authenticator app. Nothing changes until a code from it is confirmed",
          security: signedIn,
          body: body({ password: oldPassword }),
          response: {
            200: body({ secret: { type: "string" }, link: { type: "string", description: "What the QR code holds" } }),
            "4xx": errorBody,
          },
        },
      },
      async (request) => {
        const user = await confirmPassword(request, request.body.password);
        const secret = store.startAuthenticator(user.id);
        if (!secret) throw new ApiError(409, "already_on", "Two-factor sign-in is already on.");
        return { secret, link: setupLink(secret, user.email) };
      },
    );

    own.post<{ Body: { code: string } }>(
      "/me/two-factor/confirm",
      {
        config: { beforeTwoFactor: true },
        schema: {
          summary: "Turn on two-factor sign-in with the first code, and sign out everywhere else",
          security: signedIn,
          body: body({ code }),
          response: { 200: body({ recoveryCodes }), "4xx": errorBody },
        },
      },
      (request) => {
        const codes = store.together(() => {
          const made = store.confirmAuthenticator(userId(request), request.body.code, now(), request.caller.signIn!);
          if (made) noteOwn(userId(request), "two_factor_on");
          return made;
        });
        if (!codes) {
          throw new ApiError(400, "wrong_code", "That code did not work. Check that your phone sets its time automatically, then try the next one.");
        }
        return { recoveryCodes: codes };
      },
    );

    own.post<{ Body: { password: string; code: string } }>(
      "/me/two-factor/recovery-codes",
      {
        schema: {
          summary: "Make new recovery codes. The old ones stop working",
          security: signedIn,
          body: body({ password: oldPassword, code }),
          response: { 200: body({ recoveryCodes }), "4xx": errorBody },
        },
      },
      async (request) => {
        const user = await confirmPassword(request, request.body.password);
        if (!user.twoFactor) throw new ApiError(409, "not_on", "Two-factor sign-in is off.");
        checkCode(user, request.body.code);
        return store.together(() => {
          noteOwn(user.id, "recovery_codes");
          return { recoveryCodes: store.replaceRecoveryCodes(user.id) };
        });
      },
    );

    own.post<{ Body: { password: string; code: string } }>(
      "/me/two-factor/off",
      {
        schema: {
          summary: "Turn off two-factor sign-in",
          security: signedIn,
          body: body({ password: oldPassword, code }),
          response: { 200: body({}), "4xx": errorBody },
        },
      },
      async (request) => {
        const user = await confirmPassword(request, request.body.password);
        if (store.settings().requireTwoFactor) throw new ApiError(409, "two_factor_required", "This server requires two-factor sign-in, so it cannot be turned off.");
        checkCode(user, request.body.code);
        store.together(() => {
          store.removeAuthenticator(user.id);
          noteOwn(user.id, "two_factor_off");
        });
        return {};
      },
    );

    own.put<{ Body: { url?: string; titles?: boolean } }>(
      "/me/calendar",
      {
        schema: {
          summary: "Offer meetings from your calendar for gaps. They never become time by themselves",
          description:
            "The server reads the calendar when a day is opened, and keeps none of it. Its address must be public and start with https://.",
          security: signedIn,
          body: {
            ...body(
              {
                url: { ...text(2000), description: "The secret address in iCal format. Leave it out to change only the rest" },
                titles: { type: "boolean", description: "Show the names of meetings to you. Off unless turned on, and never saved" },
              },
              ["url", "titles"],
            ),
            minProperties: 1,
          },
          response: { 200: me, "4xx": errorBody },
        },
      },
      async (request) => {
        const person = userId(request);
        const old = store.calendar(person);
        const bad = new ApiError(400, "bad_calendar", new CalendarError().message);
        const url = request.body.url === undefined ? old?.url : calendarUrl(request.body.url);
        if (url === undefined) throw bad;
        if (url !== old?.url) {
          // Each try makes the server ask another one, so they are limited.
          if (!throttle.allow(`calendar:${person}`, now())) throw new ApiError(429, "too_many_tries", "Too many tries. Wait 15 minutes, then try again.");
          calendars.forget(person);
          try {
            await calendars.meetings(person, url, { from: now(), to: now() + 1, timeZone: "UTC" }, now());
          } catch {
            calendars.forget(person);
            throw bad;
          }
        }
        store.setCalendar(person, { url, titles: request.body.titles ?? old?.titles ?? false });
        return describe(store.user(person)!);
      },
    );
    own.put<{ Body: { token: string } }>(
      "/me/github",
      {
        schema: {
          summary: "Show your merged pull requests beside your time, and look up issues for tasks",
          description: "Give it a fine-grained token that can only read issues and pull requests. The server asks GitHub when a day is opened, and keeps none of the answer.",
          security: signedIn,
          body: body({ token: { ...text(500), pattern: "^[A-Za-z0-9_]+$" } }),
          response: { 200: me, "4xx": errorBody },
        },
      },
      async (request) => {
        const person = userId(request);
        const { token } = request.body;
        if (!throttle.allow(`github:${person}`, now())) throw new ApiError(429, "too_many_tries", "Too many tries. Wait 15 minutes, then try again.");
        try {
          store.setGithub(person, { token, login: await github.login(token) });
        } catch (error) {
          if (error instanceof GitHubError) throw new ApiError(400, "bad_github", error.message);
          throw error;
        }
        github.forget(person);
        return describe(store.user(person)!);
      },
    );
    own.delete(
      "/me/github",
      { schema: { summary: "Forget your GitHub token", security: signedIn, response: { 200: me, "4xx": errorBody } } },
      (request) => {
        github.forget(userId(request));
        store.removeGithub(userId(request));
        return describe(store.user(userId(request))!);
      },
    );
    own.delete(
      "/me/calendar",
      { schema: { summary: "Forget your calendar's address", security: signedIn, response: { 200: me, "4xx": errorBody } } },
      (request) => {
        calendars.forget(userId(request));
        store.removeCalendar(userId(request));
        return describe(store.user(userId(request))!);
      },
    );

    own.get(
      "/devices",
      { schema: { summary: "Your devices", security: signedIn, response: { 200: list("devices", ownDevice), "4xx": errorBody } } },
      (request) => {
        const recording = store.recordingOf(userId(request), now());
        return {
          devices: store
            .devicesOf(userId(request))
            .filter((item) => item.revokedAt === null)
            .map((item) => ({ lastRecordedAt: null, regular: false, ...item, ...recording.get(item.id) })),
        };
      },
    );

    own.post<{ Body: { name: string; agent?: { forPerson: boolean; days: number } } }>(
      "/devices",
      {
        schema: {
          summary: "Add a device. Its token is shown only once",
          security: signedIn,
          body: body(
            {
              name,
              agent: {
                ...body({
                  forPerson: { type: "boolean", description: "It may also start and stop your own timer, and add notes as you" },
                  days: { type: "integer", minimum: 1, maximum: 366, description: "Its token stops working after this many days" },
                }),
                description: "For an AI agent. Its time is kept under the name of the device, apart from yours",
              },
            },
            ["agent"],
          ),
          response: { 200: body({ device: ownDevice, token: { type: "string" } }), "4xx": errorBody },
        },
      },
      (request) => {
        const { agent } = request.body;
        const name = request.body.name.trim();
        const added = store.together(() => {
          noteOwn(userId(request), agent ? "agent_added" : "device_added", name, "devices");
          return store.createDevice(name, userId(request), agent ? { id: name, forPerson: agent.forPerson, expiresAt: now() + agent.days * 86_400_000 } : null, now());
        });
        return { ...added, device: { lastRecordedAt: null, regular: false, ...added.device } };
      },
    );

    const requestEnded = (): never => {
      throw new ApiError(404, "request_ended", "This request was already answered or has ended. Start again on the device.");
    };
    /** Codes are too long to guess, and this keeps it that way. Only wrong ones count. */
    const byCode = <T>(request: FastifyRequest, work: () => T | undefined): T => {
      const key = `request:${userId(request)}`;
      if (!throttle.allow(key, now())) throw new ApiError(429, "too_many_tries", "Too many tries. Wait 15 minutes, then try again.");
      const found = work() ?? requestEnded();
      throttle.clear(key);
      return found;
    };

    own.get<{ Params: { code: string } }>(
      "/devices/requests/:code",
      {
        schema: {
          summary: "What a device that asks to be connected calls itself",
          security: signedIn,
          params: body({ code: text(20) }),
          response: { 200: body({ name }), "4xx": errorBody },
        },
      },
      (request) => byCode(request, () => pairing.find(request.params.code, now())),
    );

    own.post<{ Params: { code: string }; Body: { allow: boolean; name?: string } }>(
      "/devices/requests/:code",
      {
        schema: {
          summary: "Allow a device to connect as you, or refuse it",
          description: "The device is added once it asks for its token.",
          security: signedIn,
          params: body({ code: text(20) }),
          body: body({ allow: { type: "boolean" }, name }, ["name"]),
          response: { 200: body({}), "4xx": errorBody },
        },
      },
      (request) => {
        const { allow, name } = request.body;
        return byCode(request, () => (pairing.answer(request.params.code, allow ? userId(request) : undefined, name?.trim(), now()) ? {} : undefined));
      },
    );

    own.put<{ Params: { id: string }; Body: { name: string } }>(
      "/devices/:id",
      {
        schema: {
          summary: "Rename a device",
          security: signedIn,
          params: idParams,
          body: body({ name }),
          response: { 200: body({}), "4xx": errorBody },
        },
      },
      (request) => {
        store.together(() => {
          const before = store.devicesOf(userId(request)).find(({ id }) => id === request.params.id)?.name ?? "";
          const name = request.body.name.trim();
          if (!store.renameDevice(userId(request), request.params.id, name)) noDevice();
          if (name !== before) noteOwn(userId(request), "device_renamed", `${before} to ${name}`, "devices");
        });
        return {};
      },
    );

    own.delete<{ Params: { id: string } }>(
      "/devices/:id",
      {
        schema: {
          summary: "Stop a device from connecting. Time it recorded stays",
          security: signedIn,
          params: idParams,
          response: { 200: body({}), "4xx": errorBody },
        },
      },
      (request) => {
        store.together(() => {
          const name = store.devicesOf(userId(request)).find(({ id }) => id === request.params.id)?.name ?? "";
          if (!store.revokeDevice(request.params.id, userId(request), now())) noDevice();
          noteOwn(userId(request), "device_removed", name, "devices");
        });
        return {};
      },
    );

    await own.register(async (people) => {
      people.addHook("onRequest", async (request) => {
        if (!permissionsOf(request.caller.role).includes("people.manage")) {
          throw new ApiError(403, "not_allowed", "Only an owner or admin can manage people.");
        }
      });
      const role = { type: "string", enum: ROLES, description: "Only an owner can make someone an owner or admin" };
      const invited = body({ person, link: { type: "string", description: "Goes after '#join=' in the web address" } });
      const shown = (request: FastifyRequest, user: User) => ({ ...user, mayChange: user.id !== userId(request) && mayManage(request.caller.role, user.role) });

      /** Everything that changes someone's account goes through here. */
      const target = (request: FastifyRequest, id: string): User => {
        const user = store.user(id) ?? noPerson();
        if (id === userId(request)) throw new ApiError(409, "yourself", "Use My profile for your own account. Only another owner can do the rest.");
        if (!mayManage(request.caller.role, user.role)) throw new ApiError(403, "not_allowed", "Only an owner can change owners and admins.");
        return user;
      };
      const mayGive = (request: FastifyRequest, wanted: Role) => {
        if (!mayManage(request.caller.role, wanted)) throw new ApiError(403, "not_allowed", "Only an owner can make someone an owner or admin.");
      };
      const note = (request: FastifyRequest, user: Pick<User, "id" | "name">, action: PersonAction, detail = "", changes: FieldChange[] = []) =>
        store.notePersonChange(userId(request), user, action, detail, now(), changes);

      people.get(
        "/people",
        { schema: { summary: "Everyone with an account", security: signedIn, response: { 200: list("people", person), "4xx": errorBody } } },
        (request) => ({ people: store.users().map((user) => shown(request, user)) }),
      );

      people.get(
        "/people/changes",
        {
          schema: {
            summary: "Who changed which account, the newest 100",
            security: signedIn,
            response: { 200: list("changes", personChange), "4xx": errorBody },
          },
        },
        () => ({ changes: store.peopleChanges() }),
      );

      people.post<{ Body: { name: string; email: string; role: Role } }>(
        "/people",
        {
          schema: {
            summary: "Add someone. They choose their own password with the link",
            security: signedIn,
            body: body({ name, email, role }),
            response: { 200: invited, "4xx": errorBody },
          },
        },
        (request) => {
          mayGive(request, request.body.role);
          checkEmail(request.body.email);
          return store.together(() => {
            const user = store.createUser({ ...request.body, name: request.body.name.trim() }, now()) ?? emailTaken();
            note(request, user, "added", user.role);
            return { person: shown(request, user), link: store.createPasswordLink(user.id, now()) };
          });
        },
      );

      people.get<{ Params: { id: string } }>(
        "/people/:id",
        {
          schema: {
            summary: "One account, with its devices and what was changed about it",
            description: "Never says when a device was used, since that would tell when its person works.",
            security: signedIn,
            params: idParams,
            response: {
              200: body({
                person,
                devices: { type: "array", items: { type: "object", properties: { id: { type: "string" }, name, createdAt: time } } },
                changes: { type: "array", items: personChange },
              }),
              "4xx": errorBody,
            },
          },
        },
        (request) => {
          const user = store.user(request.params.id) ?? noPerson();
          return {
            person: shown(request, user),
            devices: store.devicesOf(user.id).filter(({ revokedAt }) => revokedAt === null),
            changes: store.peopleChanges(user.id),
          };
        },
      );

      people.put<{ Params: { id: string }; Body: { name?: string; email?: string; role?: Role; disabled?: boolean } }>(
        "/people/:id",
        {
          schema: {
            summary: "Change someone's name, email, or role, or turn their account off or on",
            security: signedIn,
            params: idParams,
            body: { ...body({ name, email, role, disabled: { type: "boolean" } }, ["name", "email", "role", "disabled"]), minProperties: 1 },
            response: { 200: person, "4xx": errorBody },
          },
        },
        (request) => {
          const { email, role, disabled } = request.body;
          const before = target(request, request.params.id);
          if (role) mayGive(request, role);
          if (email !== undefined) checkEmail(email);
          const name = request.body.name?.trim();
          return store.together(() => {
            const result = store.changeUser(before.id, { ...request.body, ...(name && { name }) }, now());
            if (result === "missing") noPerson();
            if (result === "email_taken") emailTaken();
            if (result === "last_owner") throw new ApiError(409, "last_owner", "The server needs at least one owner.");
            const after = store.user(before.id)!;
            if (after.name !== before.name) note(request, after, "name", before.name);
            if (after.email !== before.email) note(request, after, "email");
            if (after.role !== before.role) note(request, after, "role", after.role);
            if (disabled !== undefined && disabled !== (before.status === "disabled")) note(request, after, disabled ? "off" : "on");
            return shown(request, after);
          });
        },
      );

      people.delete<{ Params: { id: string } }>(
        "/people/:id",
        {
          schema: {
            summary: "Delete someone for good, with all their time",
            description: "Someone who joined has to be turned off first, and then only an owner can do it. Submitted and reviewed time goes too. Backups keep it until they are replaced.",
            security: signedIn,
            params: idParams,
            response: { 200: body({}), "4xx": errorBody },
          },
        },
        (request) => {
          const user = target(request, request.params.id);
          const joined = user.status !== "invited";
          if (joined && !permissionsOf(request.caller.role).includes("server.manage")) {
            throw new ApiError(403, "not_allowed", "Only an owner can delete someone who joined, since their time goes too.");
          }
          store.together(() => {
            const result = joined ? store.deletePerson(user.id) : store.deleteInvited(user.id);
            if (result === "in_use") throw new ApiError(409, "in_use", "Turn the account off first. That keeps their time, and may be all you need.");
            note(request, user, "deleted", joined ? "time" : "");
          });
          store.flush();
          return {};
        },
      );

      people.put<{ Params: { id: string }; Body: { projectIds: string[] } }>(
        "/people/:id/projects",
        {
          schema: {
            summary: "Choose which projects someone is a member of, among those kept to their members",
            security: signedIn,
            params: idParams,
            body: body({ projectIds: { type: "array", maxItems: 1000, items: text(100) } }),
            response: { 200: body({}), "4xx": errorBody },
          },
        },
        (request) => {
          const user = target(request, request.params.id);
          const names = () => store.work.projects().filter(({ membersOnly, memberIds }) => membersOnly && memberIds.includes(user.id)).map(({ name }) => name).join(", ");
          store.together(() => {
            const from = names();
            store.work.setProjectsOf(user.id, request.body.projectIds);
            const to = names();
            if (from !== to) note(request, user, "projects", "", [{ field: "projects", from, to }]);
          });
          return {};
        },
      );

      people.delete<{ Params: { id: string; deviceId: string } }>(
        "/people/:id/devices/:deviceId",
        {
          schema: {
            summary: "Stop one of someone's devices from connecting, such as a lost laptop. Time it recorded stays",
            security: signedIn,
            params: { type: "object", required: ["id", "deviceId"], properties: { id: text(100), deviceId: text(100) } },
            response: { 200: body({}), "4xx": errorBody },
          },
        },
        (request) => {
          const user = target(request, request.params.id);
          const found = store.devicesOf(user.id).find(({ id }) => id === request.params.deviceId);
          store.together(() => {
            if (!found || !store.revokeDevice(found.id, user.id, now())) throw new ApiError(404, "no_device", "They have no device like that. It may already be removed.");
            note(request, user, "device_removed", found.name);
          });
          return {};
        },
      );

      people.post<{ Params: { id: string } }>(
        "/people/:id/sign-out",
        {
          schema: {
            summary: "Sign someone out of every browser. Their devices keep recording",
            security: signedIn,
            params: idParams,
            response: { 200: body({}), "4xx": errorBody },
          },
        },
        (request) => {
          const user = target(request, request.params.id);
          store.together(() => {
            store.signOutEverywhere(user.id);
            note(request, user, "signed_out");
          });
          return {};
        },
      );

      people.delete<{ Params: { id: string } }>(
        "/people/:id/two-factor",
        {
          schema: {
            summary: "Turn off two-factor sign-in for someone who lost their phone and recovery codes",
            security: signedIn,
            params: idParams,
            response: { 200: person, "4xx": errorBody },
          },
        },
        (request) => {
          const user = target(request, request.params.id);
          store.together(() => {
            if (store.removeAuthenticator(user.id)) note(request, user, "two_factor_off");
          });
          return shown(request, store.user(user.id)!);
        },
      );

      people.post<{ Params: { id: string } }>(
        "/people/:id/link",
        {
          schema: {
            summary: "Make a new password link. It replaces the last one",
            security: signedIn,
            params: idParams,
            response: { 200: invited, "4xx": errorBody },
          },
        },
        (request) => {
          const user = target(request, request.params.id);
          if (user.status === "disabled") throw new ApiError(409, "account_off", "Turn the account on first.");
          return store.together(() => {
            note(request, user, "link");
            return { person: shown(request, user), link: store.createPasswordLink(user.id, now()) };
          });
        },
      );
    });
  });
}

function emailTaken(): never {
  throw new ApiError(409, "email_taken", "Someone already has that email.");
}

function checkEmail(value: string) {
  if (!isEmail(cleanEmail(value))) throw new ApiError(400, "invalid_email", "Enter an email, such as sam@example.com.");
}

function badLink(): never {
  throw new ApiError(404, "bad_link", "This link has expired or was already used. Ask for a new one.");
}

function noDevice(): never {
  throw new ApiError(404, "no_device", "You have no device like that. It may already be removed.");
}

function noPerson(): never {
  throw new ApiError(404, "no_person", "No one on this server has that ID.");
}

async function whenFree<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof BusyError) throw new ApiError(429, "busy", "The server is busy. Try again in a moment.");
    throw error;
  }
}
