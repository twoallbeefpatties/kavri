import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  BusyError,
  checkPassword,
  cleanEmail,
  hashPassword,
  isEmail,
  permissionsOf,
  ROLES,
  Throttle,
  type Role,
} from "./access.js";
import { ApiError, cookie, errorBody, isLocalAddress, readCookie, text } from "./http.js";
import { MAX_IDLE_MINUTES, SIGN_IN_MS, type Store, type User } from "./store.js";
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
}

/** Accounts, devices, and people. */
export async function addAccountRoutes(api: FastifyInstance, { store, now, requireCaller }: Options) {
  const throttle = new Throttle();
  const describe = (user: User) => ({
    ...user,
    permissions: permissionsOf(user.role),
    idleMinutes: store.limit("idle_times", user.id),
    awayMinutes: store.limit("away_limits", user.id),
    keepActivityDays: store.keepActivityDays(user.id),
    recoveryCodesLeft: store.recoveryCodesLeft(user.id),
  });

  const begin = (request: FastifyRequest, reply: FastifyReply, user: User) => {
    const old = readCookie(request);
    const previous = old && store.callerForSignIn(old, now())?.caller.signIn;
    if (previous) store.signOut(previous);
    reply.header("set-cookie", cookie(request, store.signIn(user.id, now()), SIGN_IN_MS));
    return describe(user);
  };

  /** Counts wrong tries against one account, whoever makes them. */
  const check = async (key: string, password: string, saved: string | null) => {
    if (!throttle.allow(key, now())) {
      throw new ApiError(429, "too_many_tries", "Too many wrong passwords. Wait 15 minutes, then try again.");
    }
    const right = await whenFree(checkPassword(password, saved));
    if (right) throttle.clear(key);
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
      const user = store.createUser({ name: name.trim(), email, role: "owner", passwordHash }, now());
      if (!user) throw taken;
      return begin(request, reply, user);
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
      const right = await check(`email:${cleanEmail(email)}`, password, found?.passwordHash ?? null);
      if (!found || !right) throw new ApiError(401, "wrong_password", "That email and password do not match.");
      // Read again, since the account may have changed during the check.
      const user = store.user(found.id);
      if (user?.status !== "active") throw new ApiError(403, "account_off", "This account is turned off. Ask an owner.");
      checkCode(user, request.body.code);
      return begin(request, reply, user);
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
      const id = store.usePasswordLink(token, passwordHash, now())?.id;
      return begin(request, reply, (id && store.user(id)) || badLink());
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
      if (await check(`user:${user.id}`, password, user.passwordHash)) return user;
      throw new ApiError(400, "wrong_password", "Your current password is not right.");
    };

    own.post(
      "/auth/sign-out",
      { schema: { summary: "Sign out this browser", security: signedIn, response: { 200: body({}), "4xx": errorBody } } },
      (request, reply) => {
        store.signOut(request.caller.signIn!);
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
        if (name !== undefined) store.renameUser(userId(request), name.trim());
        if (idleMinutes !== undefined) store.setLimit("idle_times", userId(request), idleMinutes, now());
        if (awayMinutes !== undefined) store.setLimit("away_limits", userId(request), awayMinutes, now());
        if (keepActivityDays !== undefined) store.setKeepActivityDays(userId(request), keepActivityDays);
        return describe(store.user(userId(request))!);
      },
    );

    own.post<{ Body: { current: string; password: string } }>(
      "/me/password",
      {
        schema: {
          summary: "Change your password, and sign out everywhere else",
          security: signedIn,
          body: body({ current: oldPassword, password: newPassword }),
          response: { 200: body({}), "4xx": errorBody },
        },
      },
      async (request) => {
        const user = await confirmPassword(request, request.body.current);
        store.setPassword(user.id, await whenFree(hashPassword(request.body.password)), request.caller.signIn);
        return {};
      },
    );

    own.post<{ Body: { password: string } }>(
      "/me/two-factor",
      {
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
        schema: {
          summary: "Turn on two-factor sign-in with the first code, and sign out everywhere else",
          security: signedIn,
          body: body({ code }),
          response: { 200: body({ recoveryCodes }), "4xx": errorBody },
        },
      },
      (request) => {
        const codes = store.confirmAuthenticator(userId(request), request.body.code, now(), request.caller.signIn!);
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
        return { recoveryCodes: store.replaceRecoveryCodes(user.id) };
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
        checkCode(user, request.body.code);
        store.removeAuthenticator(user.id);
        return {};
      },
    );

    own.get(
      "/devices",
      { schema: { summary: "Your devices", security: signedIn, response: { 200: list("devices", device), "4xx": errorBody } } },
      (request) => ({ devices: store.devicesOf(userId(request)).filter((item) => item.revokedAt === null) }),
    );

    own.post<{ Body: { name: string } }>(
      "/devices",
      {
        schema: {
          summary: "Add a device. Its token is shown only once",
          security: signedIn,
          body: body({ name }),
          response: { 200: body({ device, token: { type: "string" } }), "4xx": errorBody },
        },
      },
      (request) => store.createDevice(request.body.name.trim(), userId(request)),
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
        if (!store.renameDevice(userId(request), request.params.id, request.body.name.trim())) noDevice();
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
        if (!store.revokeDevice(request.params.id, userId(request))) noDevice();
        return {};
      },
    );

    await own.register(async (people) => {
      people.addHook("onRequest", async (request) => {
        if (!permissionsOf(request.caller.role).includes("people.manage")) {
          throw new ApiError(403, "not_allowed", "Only an owner can manage people.");
        }
      });
      const role = { type: "string", enum: ROLES };
      const invited = body({ person, link: { type: "string", description: "Goes after '#join=' in the web address" } });

      people.get(
        "/people",
        { schema: { summary: "Everyone with an account", security: signedIn, response: { 200: list("people", person), "4xx": errorBody } } },
        () => ({ people: store.users() }),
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
          checkEmail(request.body.email);
          const user = store.createUser({ ...request.body, name: request.body.name.trim() }, now());
          if (!user) throw new ApiError(409, "email_taken", "Someone already has that email.");
          return { person: user, link: store.createPasswordLink(user.id, now()) };
        },
      );

      people.put<{ Params: { id: string }; Body: { role?: Role; disabled?: boolean } }>(
        "/people/:id",
        {
          schema: {
            summary: "Change someone's role, or turn their account off or on",
            security: signedIn,
            params: idParams,
            body: body({ role, disabled: { type: "boolean" } }, ["role", "disabled"]),
            response: { 200: person, "4xx": errorBody },
          },
        },
        (request) => {
          const { id } = request.params;
          if (id === userId(request)) throw new ApiError(409, "yourself", "Ask another owner to change your own account.");
          const result = store.changeUser(id, request.body, now());
          if (result === "missing") noPerson();
          if (result === "last_owner") throw new ApiError(409, "last_owner", "The server needs at least one owner.");
          return store.user(id);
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
          const { id } = request.params;
          if (id === userId(request)) throw new ApiError(409, "yourself", "Turn off your own in My profile.");
          if (!store.user(id)) noPerson();
          store.removeAuthenticator(id);
          return store.user(id);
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
          const user = store.user(request.params.id) ?? noPerson();
          if (user.status === "disabled") throw new ApiError(409, "account_off", "Turn the account on first.");
          return { person: user, link: store.createPasswordLink(user.id, now()) };
        },
      );
    });
  });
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
