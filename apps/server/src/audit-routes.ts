import type { FastifyInstance } from "fastify";
import { permissionsOf } from "./access.js";
import { AREAS, auditCsv, type AuditFilter } from "./audit.js";
import { ApiError, errorBody, text } from "./http.js";
import type { Store } from "./store.js";

const signedIn = [{ signIn: [] }];
const string = { type: "string" };
const time = { type: "integer", minimum: 0, maximum: 8.64e15, description: "UTC milliseconds since 1970" };
const orNull = (schema: object) => ({ ...schema, nullable: true });
const filter = {
  from: time,
  to: time,
  person: { ...text(100), description: "The ID of whoever did it, or whose account it is about" },
  area: { type: "string", enum: AREAS },
  text: { ...text(200), description: "Words to find in names, actions, and what changed" },
};
const event = {
  type: "object",
  properties: {
    id: { type: "integer" },
    at: time,
    byId: { ...orNull(string), description: "Null for the command line, and for someone who could not sign in" },
    byName: string,
    via: { type: "string", enum: ["web", "command"] },
    area: filter.area,
    action: string,
    personId: { ...orNull(string), description: "Whose account it is about, if it is about one" },
    about: { type: "string", description: "The name of what was changed, as it was then" },
    detail: string,
    changes: { type: "array", items: { type: "object", properties: { field: string, from: string, to: string } } },
  },
};

interface Options {
  store: Store;
  now: () => number;
  requireCaller: (api: FastifyInstance) => void;
}

/** Reading the audit log, for owners and admins. Nothing here or elsewhere changes or deletes a row of it. */
export async function addAuditRoutes(api: FastifyInstance, { store, now, requireCaller }: Options) {
  await api.register(async (own) => {
    requireCaller(own);
    own.addHook("onRequest", async (request) => {
      if (!request.caller.signIn) throw new ApiError(403, "sign_in_needed", "Devices cannot do this. Sign in on the web app.");
      if (!permissionsOf(request.caller.role).includes("people.manage")) throw new ApiError(403, "not_allowed", "Only an owner or admin can see the audit log.");
    });

    own.get<{ Querystring: AuditFilter & { before?: number; limit?: number } }>(
      "/audit",
      {
        schema: {
          summary: "Who changed what on this server, the newest first",
          description: "Never holds anyone's time, or an email, link, or token.",
          security: signedIn,
          querystring: {
            type: "object",
            additionalProperties: false,
            properties: {
              ...filter,
              before: { type: "integer", minimum: 1, description: "The ID of the last one you have, for the ones before it" },
              limit: { type: "integer", minimum: 1, maximum: 500, default: 100 },
            },
          },
          response: { 200: { type: "object", properties: { events: { type: "array", items: event }, more: { type: "boolean" } } }, "4xx": errorBody },
        },
      },
      (request) => {
        const { before, limit = 100, ...wanted } = request.query;
        const events = store.audit.list(wanted, limit + 1, before);
        return { events: events.slice(0, limit), more: events.length > limit };
      },
    );

    own.get<{ Querystring: AuditFilter & { format?: "csv" | "json" } }>(
      "/audit/export",
      {
        schema: {
          summary: "The audit log as a file, all of it or what a filter leaves. The export is noted too",
          security: signedIn,
          querystring: { type: "object", additionalProperties: false, properties: { ...filter, format: { type: "string", enum: ["csv", "json"], default: "csv" } } },
          response: { "4xx": errorBody },
        },
      },
      (request, reply) => {
        const { format = "csv", ...wanted } = request.query;
        const at = now();
        const events = store.audit.list(wanted, -1);
        store.audit.add({ by: request.caller.userId!, area: "server", action: "audit_exported", detail: `${events.length} as ${format.toUpperCase()}` }, at);
        reply.header("content-disposition", `attachment; filename="kavri-audit-${new Date(at).toISOString().slice(0, 10)}.${format}"`);
        if (format === "json") {
          reply.type("application/json; charset=utf-8");
          return reply.send(JSON.stringify({ format: "kavri-audit", version: 1, exportedAt: at, events }, null, 2));
        }
        reply.type("text/csv; charset=utf-8");
        // The mark at the start tells a spreadsheet that names are in UTF-8.
        return reply.send(`\ufeff${auditCsv(events)}`);
      },
    );
  });
}
