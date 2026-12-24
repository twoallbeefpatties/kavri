import fastifyStatic from "@fastify/static";
import swagger from "@fastify/swagger";
import {
  buildSessions,
  buildTimers,
  draftsFrom,
  isClockAhead,
  sameActor,
  splitByDay,
  type Actor,
  type NewEvent,
  type NewMark,
  type TimeEntry,
} from "@tymora/core";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import type { Store } from "./store.js";

declare module "fastify" {
  interface FastifyRequest {
    deviceId: string;
  }
}

const DAY = 86_400_000;
const MAX_RANGE_DAYS = 93;
const MAX_ENTRY_DAYS = 31;
/** Latest instant a JavaScript Date can hold, less room for padding. */
const MAX_TIME = 8.64e15 - 2 * DAY;

const text = (maxLength: number) => ({ type: "string", minLength: 1, maxLength });
const time = { type: "integer", minimum: 0, maximum: MAX_TIME, description: "UTC milliseconds since 1970" };
const count = { type: "integer" };

const actor = {
  type: "object",
  required: ["type"],
  additionalProperties: false,
  properties: {
    type: { type: "string", enum: ["person", "agent"] },
    id: { ...text(200), description: "Required for an agent" },
  },
};

const context = {
  type: "object",
  required: ["key"],
  additionalProperties: false,
  properties: {
    key: { ...text(500), description: "What is being worked on, such as github.com/owner/repo" },
    branch: text(500),
  },
};

const eventsBody = {
  type: "object",
  required: ["events"],
  additionalProperties: false,
  properties: {
    events: {
      type: "array",
      minItems: 1,
      maxItems: 500,
      items: {
        type: "object",
        required: ["id", "at", "timeZone", "actor", "context"],
        additionalProperties: false,
        properties: {
          id: { ...text(100), description: "Unique on this device. Sending it again is safe." },
          at: time,
          timeZone: { ...text(100), description: "IANA zone, such as America/Chicago" },
          actor,
          context,
        },
      },
    },
  },
};

const marksBody = {
  type: "object",
  required: ["marks"],
  additionalProperties: false,
  properties: {
    marks: {
      type: "array",
      minItems: 1,
      maxItems: 500,
      items: {
        type: "object",
        required: ["id", "kind", "at", "timeZone", "actor"],
        additionalProperties: false,
        properties: {
          id: { ...text(100), description: "Unique on this device. Sending it again is safe." },
          kind: {
            type: "string",
            enum: ["start", "stop", "note", "pause"],
            description: "Starting a timer stops the last one. A pause ends the recorded session, and leaves timers alone",
          },
          at: time,
          timeZone: { ...text(100), description: "IANA zone, such as America/Chicago" },
          actor,
          context: { ...context, description: "Required for a start, and for nothing else" },
          text: { ...text(2000), description: "Required for a note, and for nothing else" },
        },
      },
    },
  },
};

const timer = {
  type: "object",
  properties: {
    id: { type: "string" },
    actor,
    context,
    start: time,
    end: { ...time, description: "Missing while the timer runs" },
    timeZone: { type: "string" },
  },
};

const session = {
  type: "object",
  properties: {
    id: { type: "string" },
    actor,
    context,
    start: time,
    end: time,
    durationMs: count,
    timeZone: { type: "string" },
    deviceIds: { type: "array", items: { type: "string" } },
    eventCount: count,
    days: {
      type: "array",
      description: "The session split at local midnight",
      items: { type: "object", properties: { date: { type: "string" }, start: time, end: time } },
    },
  },
};

const rangeQuery = {
  type: "object",
  required: ["from", "to"],
  additionalProperties: false,
  properties: { from: time, to: time },
};

const entryFields = {
  status: { type: "string", enum: ["accepted", "deleted"] },
  actor,
  context,
  start: time,
  end: time,
  timeZone: text(100),
  corrected: { type: "boolean", description: "The recording had to be merged, relabeled, moved, or deleted, or the time was added by hand" },
};

const entryId = {
  type: "object",
  required: ["id"],
  properties: { id: { ...text(100), description: "Chosen by the client. Sending the same request again is safe." } },
};

const entry = { type: "object", properties: { id: { type: "string" }, ...entryFields } };

const errorBody = {
  type: "object",
  properties: {
    error: {
      type: "object",
      properties: { code: { type: "string" }, message: { type: "string" } },
    },
  },
};

const secured = [{ deviceToken: [] }];

class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface AppOptions {
  store: Store;
  logger?: boolean;
  now?: () => number;
  /** Folder with the built web app. Left out, only the API is served. */
  webRoot?: string;
}

export async function buildApp({ store, logger = false, now = Date.now, webRoot }: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger,
    bodyLimit: 1_048_576,
    // Refuse unknown fields instead of quietly dropping them.
    ajv: { customOptions: { removeAdditional: false } },
  });

  await app.register(swagger, {
    openapi: {
      info: { title: "Tymora API", version: "0.0.1" },
      components: { securitySchemes: { deviceToken: { type: "http", scheme: "bearer" } } },
    },
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    const status = error.statusCode ?? 500;
    if (status >= 500) {
      request.log.error(error);
      return reply.code(500).send({
        error: { code: "internal_error", message: "Something went wrong on the server. Check its log." },
      });
    }
    const code = error instanceof ApiError ? error.code : error.validation ? "invalid_request" : "bad_request";
    return reply.code(status).send({ error: { code, message: error.message } });
  });

  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: { code: "not_found", message: "No such endpoint. See /openapi.json." } }),
  );

  app.addHook("onSend", async (_request, reply) => {
    reply.headers({
      "content-security-policy": "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    });
  });

  if (webRoot) await app.register(fastifyStatic, { root: webRoot });

  app.get("/health", { schema: { response: { 200: { type: "object", properties: { status: { type: "string" } } } } } }, () => ({
    status: "ok",
  }));

  app.get("/openapi.json", { schema: { hide: true } }, () => app.swagger());

  // Everything registered in here needs a device token.
  await app.register(
    async (api) => {
      api.decorateRequest("deviceId", "");
      api.addHook("onRequest", async (request, reply) => {
        const token = /^Bearer ([^\s]+)$/i.exec(request.headers.authorization ?? "")?.[1];
        const deviceId = token && store.deviceIdForToken(token);
        if (!deviceId) {
          reply.header("www-authenticate", "Bearer");
          throw new ApiError(
            401,
            "unauthorized",
            "Send a valid device token as 'Authorization: Bearer <token>'. It may be missing or revoked.",
          );
        }
        request.deviceId = deviceId;
      });

      api.post<{ Body: { events: NewEvent[] } }>(
        "/events",
        {
          schema: {
            summary: "Save activity from this device",
            security: secured,
            body: eventsBody,
            response: {
              200: { type: "object", properties: { added: count, duplicates: count } },
              "4xx": errorBody,
            },
          },
        },
        (request) => {
          const { events } = request.body;
          events.forEach((event, index) => {
            checkZoneAndActor(event, `events/${index}/`);
          });
          const added = store.addEvents(request.deviceId, events, now());
          return { added, duplicates: events.length - added };
        },
      );

      api.post<{ Body: { marks: NewMark[] } }>(
        "/marks",
        {
          bodyLimit: 5 * 1_048_576,
          schema: {
            summary: "Start or stop a timer, add a note, or pause recording",
            security: secured,
            body: marksBody,
            response: {
              200: { type: "object", properties: { added: count, duplicates: count } },
              "4xx": errorBody,
            },
          },
        },
        (request) => {
          const { marks } = request.body;
          marks.forEach((mark, index) => {
            checkZoneAndActor(mark, `marks/${index}/`);
            if ((mark.kind === "start") !== "context" in mark || (mark.kind === "note") !== "text" in mark) {
              throw new ApiError(
                400,
                "invalid_mark",
                `marks/${index} must have a context only for a start, and text only for a note`,
              );
            }
          });
          const added = store.addMarks(request.deviceId, marks, now());
          return { added, duplicates: marks.length - added };
        },
      );

      api.get<{ Querystring: { agent?: string } }>(
        "/timer",
        {
          schema: {
            summary: "The running timer and the last one that ended, for the person or one agent",
            security: secured,
            querystring: { type: "object", additionalProperties: false, properties: { agent: text(200) } },
            response: { 200: { type: "object", properties: { running: timer, last: timer } }, "4xx": errorBody },
          },
        },
        (request) => {
          const { agent } = request.query;
          const who: Actor = agent === undefined ? { type: "person" } : { type: "agent", id: agent };
          const timers = currentTimers().filter((item) => sameActor(item.actor, who));
          const running = timers.find((item) => item.end === undefined);
          const last = timers.filter((item) => item.end !== undefined).at(-1);
          return { ...(running && { running }), ...(last && { last }) };
        },
      );

      api.get<{ Querystring: { from: number; to: number } }>(
        "/sessions",
        {
          schema: {
            summary: "Draft sessions that overlap a time range",
            security: secured,
            querystring: rangeQuery,
            response: {
              200: {
                type: "object",
                properties: {
                  sessions: { type: "array", items: session },
                  gaps: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        start: time,
                        end: time,
                        beforeSessionId: { type: "string" },
                        afterSessionId: { type: "string" },
                      },
                    },
                  },
                  rejected: {
                    type: "array",
                    description: "Events set aside, such as those from a clock that runs ahead",
                    items: {
                      type: "object",
                      properties: {
                        eventId: { type: "string" },
                        deviceId: { type: "string" },
                        at: time,
                        reason: { type: "string" },
                      },
                    },
                  },
                },
              },
              "4xx": errorBody,
            },
          },
        },
        (request) => {
          const { from, to } = request.query;
          const built = build(from, to);
          const overlaps = (range: { start: number; end: number }) => range.start < to && range.end >= from;
          return {
            sessions: built.sessions.filter(overlaps).map((item) => ({
              ...item,
              durationMs: item.end - item.start,
              days: splitByDay(item, item.timeZone),
            })),
            gaps: built.gaps.filter(overlaps),
            rejected: built.rejected
              .filter(({ event }) => event.at >= from && event.at < to)
              .map(({ event, reason }) => ({
                eventId: event.id,
                deviceId: event.deviceId,
                at: event.at,
                reason,
              })),
          };
        },
      );

      api.get<{ Querystring: { from: number; to: number } }>(
        "/review",
        {
          schema: {
            summary: "What is left to review in a time range, and what was decided",
            security: secured,
            querystring: rangeQuery,
            response: {
              200: {
                type: "object",
                properties: {
                  drafts: {
                    type: "array",
                    description: "Recorded time that no entry covers. A timer replaces activity at the same time",
                    items: {
                      type: "object",
                      properties: {
                        id: { type: "string" },
                        source: { type: "string", enum: ["activity", "timer"] },
                        actor,
                        context,
                        start: time,
                        end: time,
                        timeZone: text(100),
                      },
                    },
                  },
                  running: { type: "array", items: timer, description: "Timers to review once they stop" },
                  notes: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: { id: { type: "string" }, at: time, actor, text: { type: "string" } },
                    },
                  },
                  entries: { type: "array", items: entry },
                  rejected: { ...count, description: "Records set aside because their device clock ran ahead" },
                },
              },
              "4xx": errorBody,
            },
          },
        },
        (request) => {
          const { from, to } = request.query;
          const built = build(from, to);
          const timers = currentTimers();
          // Sessions and timers can reach past the range, so entries out there matter to them too.
          const reach = { from: from - DAY, to: to + DAY };
          for (const { start, end } of timers) {
            if (end === undefined || start >= to || end <= from) continue;
            reach.from = Math.min(reach.from, start);
            reach.to = Math.max(reach.to, end);
          }
          const entries = store.entriesBetween(reach.from, reach.to);
          const notes = store.notesBetween(from, to);
          const overlaps = (range: { start: number; end: number }) => range.start < to && range.end > from;
          const inRange = (at: number) => at >= from && at < to;
          return {
            drafts: draftsFrom(built.sessions, entries, timers).filter(overlaps),
            entries: entries.filter(overlaps),
            running: timers.filter((item) => item.end === undefined && item.start < to && now() > from),
            notes: notes.filter((note) => !isClockAhead(note)),
            rejected:
              built.rejected.filter(({ event }) => inRange(event.at)).length +
              [...store.timerMarks(), ...notes].filter((mark) => isClockAhead(mark) && inRange(mark.at)).length,
          };
        },
      );

      api.put<{ Params: { id: string }; Body: Omit<TimeEntry, "id"> & { replaces?: string[] } }>(
        "/entries/:id",
        {
          schema: {
            summary: "Accept, merge, relabel, or delete time",
            security: secured,
            params: entryId,
            body: {
              type: "object",
              required: ["status", "actor", "context", "start", "end", "timeZone", "corrected"],
              additionalProperties: false,
              properties: {
                ...entryFields,
                replaces: {
                  type: "array",
                  maxItems: 500,
                  items: text(100),
                  description: "Entries this one takes the place of, for a merge",
                },
              },
            },
            response: { 200: entry, "4xx": errorBody },
          },
        },
        (request) => {
          const { replaces = [], ...fields } = request.body;
          const saved = { ...fields, id: request.params.id };
          checkZoneAndActor(saved, "");
          if (saved.end <= saved.start) throw new ApiError(400, "invalid_range", "'end' must be later than 'start'");
          if (saved.end - saved.start > MAX_ENTRY_DAYS * DAY) {
            throw new ApiError(400, "entry_too_long", `An entry can cover ${MAX_ENTRY_DAYS} days at most`);
          }
          if (!store.putEntry(saved, replaces, now())) {
            throw new ApiError(
              409,
              "overlap",
              "Another entry already covers some of this time. Load the day again, or list that entry in 'replaces'.",
            );
          }
          return saved;
        },
      );

      api.delete<{ Params: { id: string } }>(
        "/entries/:id",
        {
          schema: {
            summary: "Undo a decision, so recorded time it covered is a draft again",
            security: secured,
            params: entryId,
            response: { 200: { type: "object", properties: { removed: { type: "boolean" } } }, "4xx": errorBody },
          },
        },
        (request) => ({ removed: store.removeEntry(request.params.id) }),
      );
    },
    { prefix: "/v1" },
  );

  return app;

  function currentTimers() {
    return buildTimers(store.timerMarks().filter((mark) => !isClockAhead(mark)));
  }

  function build(from: number, to: number) {
    if (to <= from) throw new ApiError(400, "invalid_range", "'to' must be later than 'from'");
    if (to - from > MAX_RANGE_DAYS * DAY) {
      throw new ApiError(400, "range_too_long", `Ask for ${MAX_RANGE_DAYS} days or fewer at a time`);
    }
    // Read a day either side so sessions that cross the edges come back whole.
    const pauses = store.pausesBetween(from - DAY, to + DAY).filter((pause) => !isClockAhead(pause));
    return buildSessions(store.eventsBetween(from - DAY, to + DAY), {}, pauses);
  }
}

function checkZoneAndActor({ timeZone, actor }: { timeZone: string; actor: Actor }, path: string) {
  if (!isTimeZone(timeZone)) {
    throw new ApiError(400, "invalid_time_zone", `${path}timeZone must be an IANA zone, such as America/Chicago`);
  }
  if ((actor.type === "agent") !== ("id" in actor)) {
    throw new ApiError(
      400,
      "invalid_actor",
      `${path}actor needs an id for an agent, and must not have one for a person`,
    );
  }
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
