import type { FastifyInstance, FastifyRequest } from "fastify";
import { permissionsOf } from "./access.js";
import { changesBetween } from "./audit.js";
import type { BackupStatus } from "./daily.js";
import type { FastifyBaseLogger } from "fastify";
import { issueUrl, parseIssue } from "@kavri/core";
import type { Calendars } from "./calendar.js";
import { GitHubError, type GitHub } from "./github.js";
import type { Updates } from "./updates.js";
import { ApiError, errorBody, text } from "./http.js";
import { erase, eraseEntry } from "./retention.js";
import type { ServerSettings, Store } from "./store.js";

const DAY = 86_400_000;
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
  calendars: Calendars;
  github: GitHub;
  updates: Updates;
}

const MAX_MEETING_DAYS = 31;
const settings = {
  currency: { type: "string", pattern: "^[A-Z]{3}$", description: "What rates are in, such as USD. Changing it does not convert them" },
  requireTwoFactor: { ...flag, description: "Everyone has to turn on two-factor before they can use the web app. Devices are not affected" },
  lookForUpdates: { ...flag, description: "Ask GitHub once a day whether there is a newer release. It is told nothing about this server" },
};

const settingsText = ({ currency, requireTwoFactor, lookForUpdates }: ServerSettings) => ({
  currency,
  "two-factor required": requireTwoFactor ? "yes" : "no",
  "look for updates": lookForUpdates ? "yes" : "no",
});

/** Deleting for good, meetings, and what an owner sees and sets for the whole server. Devices can do none of it. */
export async function addDataRoutes(api: FastifyInstance, { store, now, requireCaller, backups, calendars, github, updates }: Options) {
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

    own.get<{ Querystring: { from: number; to: number } }>(
      "/github/merged",
      {
        schema: {
          summary: "Your pull requests that were merged in a time range, to show beside your time. Empty without GitHub",
          description: "Only from repos you recorded time in within a month before. Never saved, never counted as time, and only kept in memory for a few minutes.",
          security: signedIn,
          querystring: { type: "object", required: ["from", "to"], additionalProperties: false, properties: { from: time, to: time } },
          response: {
            200: {
              type: "object",
              properties: {
                pulls: {
                  type: "array",
                  items: { type: "object", properties: { issue: { type: "string", description: "Such as owner/repo#12" }, key: { type: "string" }, at: time, title: { type: "string" }, url: { type: "string" } } },
                },
                failed: { ...flag, description: "GitHub could not be asked" },
              },
            },
            "4xx": errorBody,
          },
        },
      },
      async (request) => {
        const { from, to } = request.query;
        if (to <= from || to - from > MAX_MEETING_DAYS * DAY) throw new ApiError(400, "invalid_range", `'to' must be later than 'from', by ${MAX_MEETING_DAYS} days at most`);
        const account = store.github(me(request));
        if (!account) return { pulls: [], failed: false };
        try {
          const pulls = await github.merged(me(request), account.token, { from, to }, now());
          // Work in a repo that is not recorded should not show up here either.
          const known = new Set([...store.keysBetween(me(request), from - 30 * DAY, to)].map((key) => key.toLowerCase()));
          return { pulls: pulls.filter(({ key }) => known.has(key.toLowerCase())).map((pull) => ({ ...pull, url: issueUrl(pull.issue) })), failed: false };
        } catch (error) {
          if (!(error instanceof GitHubError)) throw error;
          return { pulls: [], failed: true };
        }
      },
    );

    own.get<{ Querystring: { issue: string } }>(
      "/github/issue",
      {
        schema: {
          summary: "The title of an issue or pull request, for naming a task after it",
          security: signedIn,
          querystring: { type: "object", required: ["issue"], additionalProperties: false, properties: { issue: { ...text(500), description: "Its address, or owner/repo#12" } } },
          response: { 200: { type: "object", properties: { issue: { type: "string" }, title: { type: "string" } } }, "4xx": errorBody },
        },
      },
      async (request) => {
        const issue = parseIssue(request.query.issue);
        if (!issue) throw new ApiError(400, "bad_issue", "Give the address of an issue on GitHub, or owner/repo#12.");
        const account = store.github(me(request));
        if (!account) throw new ApiError(409, "no_github", "Add a GitHub token in Settings first.");
        try {
          return { issue, title: await github.title(issue, account.token) };
        } catch (error) {
          if (error instanceof GitHubError) throw new ApiError(error.why === "missing" ? 404 : 409, "github_failed", error.message);
          throw error;
        }
      },
    );

    own.get<{ Querystring: { from: number; to: number; timeZone: string } }>(
      "/meetings",
      {
        schema: {
          summary: "Meetings in your calendar, to offer for gaps. Empty without a calendar",
          description: "Never saved, only kept in memory for a few minutes. All-day events, and ones that leave you free, are left out.",
          security: signedIn,
          querystring: {
            type: "object",
            required: ["from", "to", "timeZone"],
            additionalProperties: false,
            properties: { from: time, to: time, timeZone: { ...text(100), description: "For a calendar that does not say, such as America/Chicago" } },
          },
          response: {
            200: {
              type: "object",
              properties: {
                meetings: {
                  type: "array",
                  items: { type: "object", properties: { start: time, end: time, title: { type: "string", description: "Only if you turned names on" } } },
                },
                failed: { ...flag, description: "The calendar could not be read" },
              },
            },
            "4xx": errorBody,
          },
        },
      },
      async (request) => {
        const { from, to, timeZone } = request.query;
        if (to <= from || to - from > MAX_MEETING_DAYS * 86_400_000) {
          throw new ApiError(400, "invalid_range", `'to' must be later than 'from', by ${MAX_MEETING_DAYS} days at most`);
        }
        try {
          new Intl.DateTimeFormat("en", { timeZone });
        } catch {
          throw new ApiError(400, "invalid_time_zone", "That time zone is not known.");
        }
        const calendar = store.calendar(me(request));
        if (!calendar) return { meetings: [], failed: false };
        try {
          const meetings = await calendars.meetings(me(request), calendar.url, { from, to, timeZone }, now());
          return { meetings: meetings.map(({ start, end, title }) => ({ start, end, ...(calendar.titles && title && { title }) })), failed: false };
        } catch {
          // The reason could hold the address, which works like a password.
          (request.log as FastifyBaseLogger).warn("A calendar could not be read");
          return { meetings: [], failed: true };
        }
      },
    );

    const managing = (request: FastifyRequest) => {
      if (!permissionsOf(request.caller.role).includes("server.manage")) throw new ApiError(403, "not_allowed", "Only an owner can change the server.");
    };
    own.get(
      "/settings",
      { schema: { summary: "Settings of the whole server", security: signedIn, response: { 200: { type: "object", properties: settings }, "4xx": errorBody } } },
      (request) => {
        managing(request);
        return store.settings();
      },
    );
    own.put<{ Body: Partial<ServerSettings> }>(
      "/settings",
      {
        schema: {
          summary: "Change settings of the whole server",
          security: signedIn,
          body: { type: "object", minProperties: 1, additionalProperties: false, properties: settings },
          response: { 200: { type: "object", properties: settings }, "4xx": errorBody },
        },
      },
      (request) => {
        managing(request);
        if (request.body.requireTwoFactor && !store.user(me(request))!.twoFactor) {
          throw new ApiError(409, "two_factor_first", "Turn on two-factor for yourself first, in My profile.");
        }
        store.together(() => {
          const before = settingsText(store.settings());
          store.changeSettings(request.body);
          const changes = changesBetween(before, settingsText(store.settings()));
          if (changes.length > 0) store.audit.add({ by: me(request), area: "server", action: "changed", about: "Server settings", changes }, now());
        });
        return store.settings();
      },
    );

    own.get(
      "/updates",
      {
        schema: {
          summary: "Which release this server is, and whether there is a newer one",
          description: "Only looks for a newer one if `lookForUpdates` is on in the settings, and at most once a day.",
          security: signedIn,
          response: {
            200: {
              type: "object",
              properties: {
                release: { type: "string", nullable: true, description: "Null when it was built from source" },
                newer: { type: "object", nullable: true, properties: { release: { type: "string" }, url: { type: "string" } } },
                failed: { ...flag, description: "The last look did not work" },
              },
            },
            "4xx": errorBody,
          },
        },
      },
      (request) => {
        managing(request);
        return updates.status(store.settings().lookForUpdates, now());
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
                copy: {
                  type: "object",
                  nullable: true,
                  description: "The second folder that each backup is copied to. Null when none is set",
                  properties: {
                    last: { ...count, nullable: true, description: "When the newest one there was finished" },
                    failed: { ...flag, description: "The newest try did not work" },
                    sameDisk: { ...flag, description: "It seems to be on the same disk as the backups, so it would be lost with them" },
                  },
                },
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
        return backups?.() ?? { on: false, encrypted: false, keep: 0, count: 0, last: null, failed: false, copy: null };
      },
    );
  });
}
