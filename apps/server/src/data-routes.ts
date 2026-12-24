import type { FastifyInstance, FastifyRequest } from "fastify";
import { permissionsOf } from "./access.js";
import type { BackupStatus } from "./daily.js";
import { ApiError, errorBody, text } from "./http.js";
import { erase, eraseEntry } from "./retention.js";
import type { Store } from "./store.js";

const signedIn = [{ signIn: [] }];
const count = { type: "integer" };
const flag = { type: "boolean" };
const time = { type: "integer", minimum: 0, maximum: 8.64e15 - 2 * 86_400_000, description: "UTC milliseconds since 1970" };
const erased = {
  type: "object",
  properties: {
    entries: { ...count, description: "Accepted and deleted time" },
    drafts: { ...count, description: "Stretches that were still to accept" },
    activity: { ...count, description: "Recorded signals" },
    timers: count,
    notes: count,
    commits: count,
  },
};

interface Options {
  store: Store;
  now: () => number;
  requireCaller: (api: FastifyInstance) => void;
  backups?: (() => BackupStatus) | undefined;
}

/** Deleting for good, and how backups are doing. Devices can do neither. */
export async function addDataRoutes(api: FastifyInstance, { store, now, requireCaller, backups }: Options) {
  await api.register(async (own) => {
    requireCaller(own);
    own.addHook("onRequest", async (request) => {
      if (!request.caller.signIn) throw new ApiError(403, "sign_in_needed", "Devices cannot do this. Sign in on the web app.");
    });
    const me = (request: FastifyRequest) => request.caller.userId!;

    own.post<{ Body: { from: number; to: number; preview?: boolean } }>(
      "/erase",
      {
        schema: {
          summary: "Delete everything recorded about you in a time range, for good",
          description: "Backups keep it until they are replaced. With `preview`, it only counts what would go.",
          security: signedIn,
          body: {
            type: "object",
            required: ["from", "to"],
            additionalProperties: false,
            properties: { from: time, to: time, preview: flag },
          },
          response: { 200: erased, "4xx": errorBody },
        },
      },
      (request) => {
        const { from, to, preview } = request.body;
        if (to <= from) throw new ApiError(400, "invalid_range", "'to' must be later than 'from'");
        const result = erase(store, me(request), request.caller.deviceId, { from, to }, now(), preview);
        if (!preview) store.flush();
        return result;
      },
    );

    own.post<{ Params: { id: string } }>(
      "/entries/:id/erase",
      {
        schema: {
          summary: "Delete one entry for good, with whatever was recorded in it",
          security: signedIn,
          params: { type: "object", required: ["id"], properties: { id: text(100) } },
          response: { 200: erased, "4xx": errorBody },
        },
      },
      (request) => {
        const entry = store.entry(me(request), request.params.id);
        if (!entry) throw new ApiError(404, "no_entry", "You have no entry with that ID. It may already be gone.");
        const result = eraseEntry(store, me(request), request.caller.deviceId, entry, now());
        store.flush();
        return result;
      },
    );

    own.get(
      "/backups",
      {
        schema: {
          summary: "Whether the daily backups are working. They can only be read on the server itself",
          security: signedIn,
          response: {
            200: {
              type: "object",
              properties: {
                on: flag,
                encrypted: flag,
                keep: { ...count, description: "How many daily backups are kept" },
                count,
                last: { ...count, nullable: true, description: "When the newest one was made" },
                failed: { ...flag, description: "The newest try did not work" },
              },
            },
            "4xx": errorBody,
          },
        },
      },
      (request) => {
        if (!permissionsOf(request.caller.role).includes("server.manage")) {
          throw new ApiError(403, "not_allowed", "Only an owner can see backups.");
        }
        return backups?.() ?? { on: false, encrypted: false, keep: 0, count: 0, last: null, failed: false };
      },
    );
  });
}
