import type { FastifyInstance, FastifyRequest } from "fastify";
import { parseIssue } from "@kavri/core";
import { permissionsOf, type Permission } from "./access.js";
import { ApiError, errorBody, text } from "./http.js";
import type { Store } from "./store.js";
import { COLUMNS, type Column, type ProjectChanges, type Viewer } from "./work.js";

const DAY = 86_400_000;
const MAX_DAYS = 400;

const signedIn = [{ signIn: [] }];
const string = { type: "string" };
const integer = { type: "integer" };
const flag = { type: "boolean" };
const id = text(100);
const orNull = (schema: object) => ({ ...schema, nullable: true });
const name = { ...text(200), pattern: "\\S" };
const date = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Such as 2026-12-21" };
const time = { type: "integer", minimum: 0, maximum: 8.64e15, description: "UTC milliseconds since 1970" };
const idParams = { type: "object", required: ["id"], properties: { id } };
const object = (properties: Record<string, object>, required = Object.keys(properties)) => ({
  type: "object",
  required,
  additionalProperties: false,
  properties,
});
const list = (items: object) => ({ type: "array", items });
const repos = { type: "array", maxItems: 200, items: text(500), description: "Repos or labels whose time belongs here" };
const needsReview = { ...flag, description: "Time on it is submitted for someone to look over. Off unless turned on" };
const membersOnly = { ...flag, description: "Only its members and owners see it, its tasks, and its client. Off, everyone does" };
const memberIds = { type: "array", maxItems: 1000, items: id };
const rate = object({
  since: { type: "integer", minimum: 0, maximum: 8.64e15, description: "The moment it counts from, in UTC milliseconds. 0 for all time" },
  cents: { type: "integer", minimum: 0, maximum: 100_000_000, description: "What an hour is worth, in hundredths. 0 for no rate" },
});
const billable = { ...flag, description: "Whether time of this kind is worth its project's rate. On unless turned off" };
const column = { type: "string", enum: COLUMNS };
const issue = { ...orNull(text(500)), description: "An issue on GitHub: its address, or owner/repo#12. A branch made from it suggests this task" };
/** Kept in one form, so a link made from it can only lead to GitHub. */
function issueOf({ issue }: { issue?: string | null }): { issue?: string | null } {
  if (issue === undefined || issue === null) return issue === null ? { issue } : {};
  const found = parseIssue(issue);
  if (!found) throw new ApiError(400, "bad_issue", "Give the address of an issue on GitHub, or owner/repo#12.");
  return { issue: found };
}

const catalog = object({
  clients: list(object({ id, name: string, contact: string, archived: flag })),
  projects: list(object({ id, clientId: orNull(string), name: string, prefix: string, repos, needsReview: flag, membersOnly, memberIds: list(id), rates: { ...list(rate), description: "Oldest first. Empty for people who do not manage projects" }, archived: flag })),
  tasks: list(object({ id, key: string, projectId: id, personId: orNull(string), name: string, column, issue: orNull(string), archived: flag })),
  workTypes: list(object({ id, name: string, billable, archived: flag })),
  currency: { type: "string", description: "What rates are in, such as USD" },
  people: list(object({ id, name: string, active: flag, manages: { ...flag, description: "Sees every project" } })),
});
const review = object({
  personId: id,
  projectId: id,
  week: date,
  start: time,
  end: time,
  status: { type: "string", enum: ["submitted", "reviewed", "returned"] },
  note: string,
  submittedAt: time,
  decidedAt: orNull(integer),
  decidedBy: orNull(string),
  total: integer,
});
const person = object({ id, name: string, weeklyHours: { type: "number" }, daysOff: orNull(integer) });
const timeOff = object({
  id,
  personId: id,
  kind: string,
  firstDay: date,
  lastDay: date,
  status: { type: "string", enum: ["waiting", "approved", "declined"] },
  decidedBy: orNull(string),
});

interface Options {
  store: Store;
  now: () => number;
  requireCaller: (api: FastifyInstance) => void;
}

/** What time links to, for people who signed in. Devices cannot reach any of it. */
export async function addWorkRoutes(api: FastifyInstance, { store, now, requireCaller }: Options) {
  const { work } = store;
  await api.register(async (own) => {
    requireCaller(own);
    own.addHook("onRequest", async (request) => {
      if (!request.caller.signIn) throw new ApiError(403, "sign_in_needed", "Devices cannot do this. Sign in on the web app.");
    });

    const me = (request: FastifyRequest) => request.caller.userId!;
    const may = (request: FastifyRequest, permission: Permission) => permissionsOf(request.caller.role).includes(permission);
    const need = (permission: Permission, what: string) => async (request: FastifyRequest) => {
      if (!may(request, permission)) throw new ApiError(403, "not_allowed", `Only an owner or admin can ${what}.`);
    };
    const managing = need("projects.manage", "change clients, projects, work types, and plans");
    const reviewing = need("time.review", "review time and decide on time off");
    const viewer = (request: FastifyRequest): Viewer => ({ id: me(request), reviewer: may(request, "time.review") });
    const reply = (ok: object) => ({ 200: ok, "4xx": errorBody });
    const made = object({ id });
    const done = object({});

    own.get(
      "/catalog",
      { schema: { summary: "The clients, projects, tasks, work types, and names of people that you may see", security: signedIn, response: reply(catalog) } },
      (request) => ({
        ...work.catalog(me(request)),
        currency: store.settings().currency,
        people: store.users().filter(work.sees(me(request))).map((user) => ({ id: user.id, name: user.name, active: user.status !== "disabled", manages: permissionsOf(user.role).includes("projects.manage") })),
      }),
    );

    own.get(
      "/export",
      {
        schema: {
          summary: "Everything recorded about you, as one file",
          security: signedIn,
          response: reply({ type: "object", additionalProperties: true }),
        },
      },
      (request, response) => {
        const at = now();
        response.header("content-disposition", `attachment; filename="kavri-export-${new Date(at).toISOString().slice(0, 10)}.json"`);
        return { format: "kavri-export", version: 1, exportedAt: at, ...store.exportOf(me(request)) };
      },
    );

    // --- Clients, projects, and work types

    own.post<{ Body: { name: string; contact?: string } }>(
      "/clients",
      {
        onRequest: managing,
        schema: {
          summary: "Add a client",
          security: signedIn,
          body: object({ name, contact: { type: "string", maxLength: 200 } }, ["name"]),
          response: reply(made),
        },
      },
      (request) => ({ id: work.addClient(request.body, now()) }),
    );
    own.put<{ Params: { id: string }; Body: { name?: string; contact?: string; archived?: boolean } }>(
      "/clients/:id",
      {
        onRequest: managing,
        schema: {
          summary: "Change or archive a client",
          security: signedIn,
          params: idParams,
          body: object({ name, contact: { type: "string", maxLength: 200 }, archived: flag }, []),
          response: reply(done),
        },
      },
      (request) => {
        work.changeClient(request.params.id, request.body, now());
        return {};
      },
    );

    own.post<{ Body: Omit<ProjectChanges, "archived"> & { name: string; prefix?: string } }>(
      "/projects",
      {
        onRequest: managing,
        schema: {
          summary: "Add a project",
          security: signedIn,
          body: object(
            {
              name,
              clientId: orNull(id),
              prefix: { type: "string", pattern: "^[A-Za-z][A-Za-z0-9]{1,7}$", description: "Starts its task keys. Made from the name if left out" },
              repos,
              needsReview,
              membersOnly,
              memberIds,
              rate,
            },
            ["name"],
          ),
          response: reply(made),
        },
      },
      (request) => {
        checkRepos(request.body.repos);
        return { id: work.addProject(request.body, now()) };
      },
    );
    own.put<{ Params: { id: string }; Body: ProjectChanges }>(
      "/projects/:id",
      {
        onRequest: managing,
        schema: {
          summary: "Change or archive a project. Accepted time for a new repo joins it",
          description: "A rate takes the place of every rate from its moment on. Earlier time keeps what it was worth.",
          security: signedIn,
          params: idParams,
          body: object({ name, clientId: orNull(id), repos, needsReview, membersOnly, memberIds, rate, archived: flag }, []),
          response: reply(done),
        },
      },
      (request) => {
        checkRepos(request.body.repos);
        work.changeProject(request.params.id, request.body, now());
        return {};
      },
    );

    own.get(
      "/repo-matches",
      {
        schema: {
          summary: "Repos of yours that are probably the same one under several names",
          description: "They start from the same commit. A fork does too, so nothing is combined until a person decides.",
          security: signedIn,
          response: reply(
            object({ matches: list(object({ repos, projectId: { ...orNull(string), description: "The project that already has this repo under another name" } })) }),
          ),
        },
      },
      (request) => ({
        matches: store.repos.matches(me(request)).filter(({ projectId }) => projectId === null || work.isOn(me(request), projectId)),
      }),
    );
    own.post<{ Body: { repos: string[] } }>(
      "/repo-matches/keep-apart",
      {
        schema: {
          summary: "Stop suggesting that these repos of yours are the same",
          security: signedIn,
          body: object({ repos }),
          response: reply(done),
        },
      },
      (request) => {
        store.repos.keepApart(me(request), request.body.repos);
        return {};
      },
    );

    own.post<{ Body: { name: string; billable?: boolean } }>(
      "/work-types",
      { onRequest: managing, schema: { summary: "Add a work type", security: signedIn, body: object({ name, billable }, ["name"]), response: reply(made) } },
      (request) => ({ id: work.addWorkType(request.body, now()) }),
    );
    own.put<{ Params: { id: string }; Body: { name?: string; billable?: boolean; archived?: boolean } }>(
      "/work-types/:id",
      {
        onRequest: managing,
        schema: {
          summary: "Change or archive a work type",
          security: signedIn,
          params: idParams,
          body: object({ name, billable, archived: flag }, []),
          response: reply(done),
        },
      },
      (request) => {
        work.changeWorkType(request.params.id, request.body, now());
        return {};
      },
    );

    // --- Tasks. Everyone works on the board.

    own.post<{ Body: { name: string; projectId: string; personId?: string | null; column?: Column; issue?: string | null } }>(
      "/tasks",
      {
        schema: {
          summary: "Add a task",
          security: signedIn,
          body: object({ name, projectId: id, personId: orNull(id), column, issue }, ["name", "projectId"]),
          response: reply(made),
        },
      },
      (request) => ({ id: work.addTask(me(request), { ...request.body, ...issueOf(request.body) }, now()) }),
    );
    own.put<{
      Params: { id: string };
      Body: { name?: string; projectId?: string; personId?: string | null; archived?: boolean; column?: Column; issue?: string | null; before?: string | null };
    }>(
      "/tasks/:id",
      {
        schema: {
          summary: "Change, move, or archive a task. Its time follows it to another project",
          security: signedIn,
          params: idParams,
          body: object(
            {
              name,
              projectId: id,
              personId: orNull(id),
              archived: flag,
              column,
              issue,
              before: { ...orNull(id), description: "The task to put it in front of, or null for the end" },
            },
            [],
          ),
          response: reply(done),
        },
      },
      (request) => {
        work.changeTask(me(request), request.params.id, { ...request.body, ...issueOf(request.body) }, now());
        return {};
      },
    );

    for (const [path, table, summary] of [
      ["clients", "clients", "Delete a client that has no projects"],
      ["projects", "projects", "Delete a project that nothing links to"],
      ["work-types", "work_types", "Delete a work type that no time has"],
      ["tasks", "tasks", "Delete a task that has no time"],
    ] as const) {
      own.delete<{ Params: { id: string } }>(
        `/${path}/:id`,
        {
          ...(table !== "tasks" && { onRequest: managing }),
          schema: { summary, security: signedIn, params: idParams, response: reply(done) },
        },
        (request) => {
          work.remove(me(request), table, request.params.id);
          return {};
        },
      );
    }

    // --- Time: your own, and for reviewers, what others submitted

    own.get<{ Querystring: { from?: number; to?: number; task?: string } }>(
      "/time",
      {
        schema: {
          summary: "Accepted time you may see, in a range or for one task",
          description: "Your own time. Reviewers also get what others submitted for review. Agents are left out.",
          security: signedIn,
          querystring: object({ from: time, to: time, task: id }, []),
          response: reply(
            object({
              entries: list(
                object({ id, personId: id, key: string, start: time, end: time, projectId: id, taskId: id, workTypeId: id }, [
                  "id",
                  "personId",
                  "key",
                  "start",
                  "end",
                ]),
              ),
            }),
          ),
        },
      },
      (request) => {
        const { from, to, task } = request.query;
        if (task !== undefined) return { entries: work.entries(viewer(request), { taskId: task }) };
        if (from === undefined || to === undefined || to <= from || to - from > MAX_DAYS * DAY) {
          throw new ApiError(400, "invalid_range", `Give a task, or 'from' and a later 'to' within ${MAX_DAYS} days.`);
        }
        return { entries: work.entries(viewer(request), { from, to }) };
      },
    );

    own.get(
      "/task-times",
      {
        schema: {
          summary: "All time linked to each task that you may see. Agent time is never part of person time",
          security: signedIn,
          response: reply(object({ tasks: list(object({ taskId: id, person: integer, agent: integer })) })),
        },
      },
      (request) => ({ tasks: work.taskTimes(viewer(request)) }),
    );

    // --- Review, only for projects that ask for it

    own.get<{ Querystring: { from: string; to: string } }>(
      "/reviews",
      {
        schema: {
          summary: "Weeks on projects that were submitted for review: yours, and for reviewers, everyone's",
          security: signedIn,
          querystring: object({ from: date, to: date }),
          response: reply(object({ reviews: list(review) })),
        },
      },
      (request) => ({ reviews: work.reviews(viewer(request), day(request.query.from), day(request.query.to)) }),
    );
    own.put<{ Params: { week: string }; Body: { start: number; end: number } }>(
      "/reviews/:week",
      {
        schema: {
          summary: "Submit your week on every project that asks for review. That time cannot change until it comes back",
          security: signedIn,
          params: object({ week: date }),
          body: object({ start: time, end: time }),
          response: reply(done),
        },
      },
      (request) => {
        const { start, end } = request.body;
        const monday = mondayOf(request.params.week);
        const at = Date.parse(`${monday}T00:00:00Z`);
        // Local midnight is never more than 14 hours from UTC, and a clock change moves an end by an hour or so.
        const near = (value: number, expected: number) => Math.abs(value - expected) <= DAY * 0.65;
        if (!near(start, at) || !near(end, at + 7 * DAY) || Math.abs(end - start - 7 * DAY) > DAY / 8) {
          throw new ApiError(400, "invalid_range", "'start' and 'end' must be the local midnights around that week.");
        }
        work.submitWeek(me(request), { week: monday, start, end }, now());
        return {};
      },
    );
    own.delete<{ Params: { week: string } }>(
      "/reviews/:week",
      { schema: { summary: "Take back what is still waiting", security: signedIn, params: object({ week: date }), response: reply(done) } },
      (request) => {
        work.takeBackWeek(me(request), request.params.week);
        return {};
      },
    );
    own.post<{
      Body: { personId: string; projectId: string; week: string; status: "reviewed" | "returned"; submittedAt: number; note?: string };
    }>(
      "/reviews/decide",
      {
        onRequest: reviewing,
        schema: {
          summary: "Mark someone's week on a project as reviewed, or send it back",
          security: signedIn,
          body: object(
            {
              personId: id,
              projectId: id,
              week: date,
              status: { type: "string", enum: ["reviewed", "returned"] },
              submittedAt: { ...time, description: "From what you looked at, so a newer one is never decided unseen" },
              note: { type: "string", maxLength: 1000 },
            },
            ["personId", "projectId", "week", "status", "submittedAt"],
          ),
          response: reply(done),
        },
      },
      (request) => {
        work.decideReview(me(request), request.body, now());
        return {};
      },
    );

    // --- Forecast and time off

    own.get<{ Querystring: { from: string; to: string } }>(
      "/plans",
      {
        schema: {
          summary: "Planned hours: yours, and for owners, everyone's",
          security: signedIn,
          querystring: object({ from: date, to: date }),
          response: reply(
            object({
              people: list(person),
              plans: list(object({ personId: id, projectId: id, week: date, hours: { type: "number" } })),
              timeOff: list(timeOff),
            }),
          ),
        },
      },
      (request) => {
        const who = may(request, "projects.manage") ? undefined : me(request);
        return {
          people: work.hours(who),
          plans: work.plans(who, day(request.query.from), day(request.query.to)).filter(({ projectId }) => work.isOn(me(request), projectId)),
          timeOff: work.timeOff(who).filter((item) => item.status === "approved"),
        };
      },
    );
    own.put<{ Body: { personId: string; projectId: string; week: string; hours: number } }>(
      "/plans",
      {
        onRequest: managing,
        schema: {
          summary: "Plan someone's hours on a project for a week. Zero removes the plan",
          security: signedIn,
          body: object({ personId: id, projectId: id, week: date, hours: { type: "number", minimum: 0, maximum: 168 } }),
          response: reply(done),
        },
      },
      (request) => {
        work.setPlan({ ...request.body, week: mondayOf(request.body.week) });
        return {};
      },
    );
    own.put<{ Params: { id: string }; Body: { weeklyHours?: number; daysOff?: number | null } }>(
      "/people/:id/hours",
      {
        onRequest: managing,
        schema: {
          summary: "Set how many hours someone works in a week, and their days off in a year",
          security: signedIn,
          params: idParams,
          body: object(
            { weeklyHours: { type: "number", minimum: 0, maximum: 168 }, daysOff: { type: "integer", minimum: 0, maximum: 366, nullable: true } },
            [],
          ),
          response: reply(done),
        },
      },
      (request) => {
        work.setHours(request.params.id, request.body);
        return {};
      },
    );

    own.get(
      "/time-off",
      {
        schema: {
          summary: "Time off: yours, and for reviewers, everyone's",
          security: signedIn,
          response: reply(object({ people: list(person), timeOff: list(timeOff) })),
        },
      },
      (request) => {
        const who = may(request, "time.review") ? undefined : me(request);
        return { people: work.hours(who), timeOff: work.timeOff(who) };
      },
    );
    own.post<{ Body: { kind: string; firstDay: string; lastDay: string } }>(
      "/time-off",
      {
        schema: {
          summary: "Ask for time off. A reviewer's own is approved at once",
          security: signedIn,
          body: object({ kind: { ...text(50), pattern: "\\S" }, firstDay: date, lastDay: date }),
          response: reply(made),
        },
      },
      (request) => {
        const { kind } = request.body;
        const [firstDay, lastDay] = [day(request.body.firstDay), day(request.body.lastDay)];
        if (lastDay < firstDay) throw new ApiError(400, "invalid_range", "The last day must be on or after the first.");
        if (Date.parse(lastDay) - Date.parse(firstDay) > 366 * DAY) throw new ApiError(400, "range_too_long", "Choose a year or less.");
        return { id: work.askTimeOff(viewer(request), { kind, firstDay, lastDay }, now()) };
      },
    );
    own.put<{ Params: { id: string }; Body: { status: "approved" | "declined" } }>(
      "/time-off/:id",
      {
        onRequest: reviewing,
        schema: {
          summary: "Approve or decline time off",
          security: signedIn,
          params: idParams,
          body: object({ status: { type: "string", enum: ["approved", "declined"] } }),
          response: reply(done),
        },
      },
      (request) => {
        work.decideTimeOff(me(request), request.params.id, request.body.status, now());
        return {};
      },
    );
    own.delete<{ Params: { id: string } }>(
      "/time-off/:id",
      { schema: { summary: "Cancel your time off", security: signedIn, params: idParams, response: reply(done) } },
      (request) => {
        work.removeTimeOff(me(request), request.params.id);
        return {};
      },
    );
  });
}

/** The pattern lets through days that do not exist, such as 2026-02-31. */
function day(value: string): string {
  const at = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== value) {
    throw new ApiError(400, "invalid_date", `${value} is not a day.`);
  }
  return value;
}

function mondayOf(value: string): string {
  if (new Date(`${day(value)}T00:00:00Z`).getUTCDay() !== 1) throw new ApiError(400, "invalid_date", "A week starts on a Monday.");
  return value;
}

/** Remotes can hold passwords, so only cleaned names are kept. */
export function checkRepos(repos: readonly string[] = []) {
  if (repos.some((repo) => repo.includes("://") || repo.includes("@") || repo.trim() !== repo)) {
    throw new ApiError(400, "invalid_repo", "Give repos as names, such as github.com/owner/repo, not web addresses.");
  }
}
