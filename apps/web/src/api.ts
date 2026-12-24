import type { NewMark, Range, Review, TimeEntry, Timer } from "@kavri/core";
import type { Catalog, Column, PersonHours, Plan, ProjectReview, SharedEntry, TimeOff } from "./work.js";

export class SignedOutError extends Error {}

/** What the server refused, with its short name for why. */
export class RefusedError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

export interface Me {
  id: string;
  name: string;
  email: string;
  role: string;
  permissions: string[];
  /** A recorded session ends after this long without activity. */
  idleMinutes: number;
  /** This long away from the computer ends it too. */
  awayMinutes: number;
  /** Older recorded activity is deleted. Null keeps it. */
  keepActivityDays: number | null;
  twoFactor: boolean;
  recoveryCodesLeft: number;
}
/** How much was deleted for good, or would be. */
export interface Erased {
  entries: number;
  drafts: number;
  activity: number;
  timers: number;
  notes: number;
  commits: number;
}
export interface Backups {
  on: boolean;
  encrypted: boolean;
  keep: number;
  count: number;
  last: number | null;
  failed: boolean;
}
export interface Person {
  id: string;
  name: string;
  email: string;
  role: string;
  status: "invited" | "active" | "disabled";
  twoFactor: boolean;
}
/** Names of what is probably one repo, and the project that has it under another name, if one does. */
export interface RepoMatch {
  repos: string[];
  projectId: string | null;
}
export interface Device {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number | null;
}

type Kind = "clients" | "projects" | "work-types" | "tasks";
interface Fields {
  name?: string;
  archived?: boolean;
  contact?: string;
  clientId?: string | null;
  prefix?: string;
  repos?: string[];
  needsReview?: boolean;
  projectId?: string;
  personId?: string | null;
  column?: Column;
  before?: string | null;
}

/** The browser sends the sign-in by itself, as a cookie that this code cannot read. */
export class Api {
  auth() {
    return this.#send<{ needsSetup: boolean; canSetUp: boolean; me?: Me }>("GET", "/v1/auth");
  }

  setUp(account: { name: string; email: string; password: string }) {
    return this.#send<Me>("POST", "/v1/auth/setup", account);
  }

  signIn(email: string, password: string, code?: string) {
    return this.#send<Me>("POST", "/v1/auth/sign-in", { email, password, ...(code && { code }) });
  }

  signOut() {
    return this.#send("POST", "/v1/auth/sign-out");
  }

  linkOwner(token: string) {
    return this.#send<{ name: string; email: string; twoFactor: boolean }>("POST", "/v1/auth/link", { token });
  }

  join(token: string, password: string, code?: string) {
    return this.#send<Me>("POST", "/v1/auth/join", { token, password, ...(code && { code }) });
  }

  changeMe(changes: { name?: string; idleMinutes?: number; awayMinutes?: number; keepActivityDays?: number | null }) {
    return this.#send<Me>("PUT", "/v1/me", changes);
  }

  changePassword(current: string, password: string) {
    return this.#send("POST", "/v1/me/password", { current, password });
  }

  startTwoFactor(password: string) {
    return this.#send<{ secret: string; link: string }>("POST", "/v1/me/two-factor", { password });
  }

  confirmTwoFactor(code: string) {
    return this.#send<{ recoveryCodes: string[] }>("POST", "/v1/me/two-factor/confirm", { code });
  }

  newRecoveryCodes(password: string, code: string) {
    return this.#send<{ recoveryCodes: string[] }>("POST", "/v1/me/two-factor/recovery-codes", { password, code });
  }

  stopTwoFactor(password: string, code: string) {
    return this.#send("POST", "/v1/me/two-factor/off", { password, code });
  }

  /** For someone who lost their phone. */
  stopTwoFactorOf(id: string) {
    return this.#send<Person>("DELETE", `/v1/people/${encodeURIComponent(id)}/two-factor`);
  }

  /** Deletes one entry for good, with whatever was recorded in it. */
  eraseEntry(id: string) {
    return this.#send<Erased>("POST", `/v1/entries/${encodeURIComponent(id)}/erase`);
  }

  /** A preview only counts. */
  erase({ start, end }: Range, preview: boolean) {
    return this.#send<Erased>("POST", "/v1/erase", { from: start, to: end, preview });
  }

  backups() {
    return this.#send<Backups>("GET", "/v1/backups");
  }

  devices() {
    return this.#send<{ devices: Device[] }>("GET", "/v1/devices");
  }

  addDevice(name: string) {
    return this.#send<{ device: Device; token: string }>("POST", "/v1/devices", { name });
  }

  renameDevice(id: string, name: string) {
    return this.#send("PUT", `/v1/devices/${encodeURIComponent(id)}`, { name });
  }

  removeDevice(id: string) {
    return this.#send("DELETE", `/v1/devices/${encodeURIComponent(id)}`);
  }

  people() {
    return this.#send<{ people: Person[] }>("GET", "/v1/people");
  }

  addPerson(person: { name: string; email: string; role: string }) {
    return this.#send<{ person: Person; link: string }>("POST", "/v1/people", person);
  }

  changePerson(id: string, changes: { role?: string; disabled?: boolean }) {
    return this.#send<Person>("PUT", `/v1/people/${encodeURIComponent(id)}`, changes);
  }

  newLink(id: string) {
    return this.#send<{ person: Person; link: string }>("POST", `/v1/people/${encodeURIComponent(id)}/link`);
  }

  review(from: number, to: number) {
    return this.#send<Review>("GET", `/v1/review?from=${from}&to=${to}`);
  }

  save({ id, ...fields }: TimeEntry, replaces: string[] = []) {
    return this.#send<TimeEntry>("PUT", `/v1/entries/${encodeURIComponent(id)}`, { ...fields, replaces });
  }

  undo(id: string) {
    return this.#send<{ removed: boolean }>("DELETE", `/v1/entries/${encodeURIComponent(id)}`);
  }

  /** Adds many at once, 500 at most. Sending the same ones again is safe. */
  importEntries(entries: readonly TimeEntry[]) {
    return this.#send<{ added: number; skipped: { id: string; reason: "known" | "overlap" | "locked" }[] }>("POST", "/v1/entries/import", { entries });
  }

  /** Undoes many at once, 500 at most. */
  removeEntries(ids: readonly string[]) {
    return this.#send<{ removed: number }>("POST", "/v1/entries/remove", { ids });
  }

  timer() {
    return this.#send<{ running?: Timer; last?: Timer }>("GET", "/v1/timer");
  }

  /** Sending the same mark again is safe. */
  mark(mark: NewMark) {
    return this.#send<{ added: number }>("POST", "/v1/marks", { marks: [mark] });
  }

  catalog() {
    return this.#send<Catalog>("GET", "/v1/catalog");
  }

  /** Adds a client, project, work type, or task. */
  add(kind: Kind, fields: Fields) {
    return this.#send<{ id: string }>("POST", `/v1/${kind}`, fields);
  }

  change(kind: Kind, id: string, changes: Fields) {
    return this.#send("PUT", `/v1/${kind}/${encodeURIComponent(id)}`, changes);
  }

  repoMatches() {
    return this.#send<{ matches: RepoMatch[] }>("GET", "/v1/repo-matches");
  }

  keepApart(repos: readonly string[]) {
    return this.#send("POST", "/v1/repo-matches/keep-apart", { repos });
  }

  remove(kind: Kind | "time-off", id: string) {
    return this.#send("DELETE", `/v1/${kind}/${encodeURIComponent(id)}`);
  }

  /** Your own accepted time, and for reviewers, what others submitted. */
  time({ start, end }: Range) {
    return this.#send<{ entries: SharedEntry[] }>("GET", `/v1/time?from=${start}&to=${end}`);
  }

  timeOfTask(id: string) {
    return this.#send<{ entries: SharedEntry[] }>("GET", `/v1/time?task=${encodeURIComponent(id)}`);
  }

  taskTimes() {
    return this.#send<{ tasks: { taskId: string; person: number; agent: number }[] }>("GET", "/v1/task-times");
  }

  reviews(from: string, to: string) {
    return this.#send<{ reviews: ProjectReview[] }>("GET", `/v1/reviews?from=${from}&to=${to}`);
  }

  submitWeek(week: string, { start, end }: Range) {
    return this.#send("PUT", `/v1/reviews/${week}`, { start, end });
  }

  takeBackWeek(week: string) {
    return this.#send("DELETE", `/v1/reviews/${week}`);
  }

  decideReview({ personId, projectId, week, submittedAt }: ProjectReview, status: "reviewed" | "returned", note = "") {
    return this.#send("POST", "/v1/reviews/decide", { personId, projectId, week, submittedAt, status, note });
  }

  plans(from: string, to: string) {
    return this.#send<{ people: PersonHours[]; plans: Plan[]; timeOff: TimeOff[] }>("GET", `/v1/plans?from=${from}&to=${to}`);
  }

  setPlan(plan: Plan) {
    return this.#send("PUT", "/v1/plans", plan);
  }

  setHours(id: string, hours: { weeklyHours: number; daysOff: number | null }) {
    return this.#send("PUT", `/v1/people/${encodeURIComponent(id)}/hours`, hours);
  }

  timeOff() {
    return this.#send<{ people: PersonHours[]; timeOff: TimeOff[] }>("GET", "/v1/time-off");
  }

  askTimeOff(fields: { kind: string; firstDay: string; lastDay: string }) {
    return this.#send("POST", "/v1/time-off", fields);
  }

  decideTimeOff(id: string, status: "approved" | "declined") {
    return this.#send("PUT", `/v1/time-off/${encodeURIComponent(id)}`, { status });
  }

  async #send<T>(method: string, path: string, body?: object): Promise<T> {
    const response = await fetch(path, {
      method,
      ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => {
      throw new Error("Could not reach the server. Check that it is running, then try again.");
    });
    const reply = await response.json().catch(() => undefined);
    if (reply?.error?.code === "unauthorized") throw new SignedOutError("You were signed out. Sign in again.");
    if (!response.ok) {
      throw new RefusedError(reply?.error?.message ?? `The server answered with an error (${response.status}).`, reply?.error?.code ?? "");
    }
    return reply as T;
  }
}

/** crypto.randomUUID is missing on plain HTTP, which is how the page loads over a VPN. */
export function newId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
