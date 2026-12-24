import swagger from "@fastify/swagger";
import { buildSessions, splitByDay, type NewEvent } from "@tymora/core";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import type { Store } from "./store.js";

declare module "fastify" {
  interface FastifyRequest {
    deviceId: string;
  }
}

const DAY = 86_400_000;
const MAX_RANGE_DAYS = 93;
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
}

export async function buildApp({ store, logger = false, now = Date.now }: AppOptions): Promise<FastifyInstance> {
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
            if (!isTimeZone(event.timeZone)) {
              throw new ApiError(
                400,
                "invalid_time_zone",
                `events/${index}/timeZone must be an IANA zone, such as America/Chicago`,
              );
            }
            if ((event.actor.type === "agent") !== ("id" in event.actor)) {
              throw new ApiError(
                400,
                "invalid_actor",
                `events/${index}/actor needs an id for an agent, and must not have one for a person`,
              );
            }
          });
          const added = store.addEvents(request.deviceId, events, now());
          return { added, duplicates: events.length - added };
        },
      );

      api.get<{ Querystring: { from: number; to: number } }>(
        "/sessions",
        {
          schema: {
            summary: "Draft sessions that overlap a time range",
            security: secured,
            querystring: {
              type: "object",
              required: ["from", "to"],
              additionalProperties: false,
              properties: { from: time, to: time },
            },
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
          if (to <= from) throw new ApiError(400, "invalid_range", "'to' must be later than 'from'");
          if (to - from > MAX_RANGE_DAYS * DAY) {
            throw new ApiError(400, "range_too_long", `Ask for ${MAX_RANGE_DAYS} days or fewer at a time`);
          }

          // Read a day either side so sessions that cross the edges come back whole.
          const built = buildSessions(store.eventsBetween(from - DAY, to + DAY));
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
    },
    { prefix: "/v1" },
  );

  return app;
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
