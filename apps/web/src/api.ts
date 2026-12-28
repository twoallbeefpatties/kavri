import type { Links, NewMark, Range, Review, TimeEntry, Timer } from "@kavri/core";
import type { Catalog, Column, PersonHours, Plan, ProjectReview, Rate, SharedEntry } from "./work.js";

export class SignedOutError extends Error {}

/** What the server refused, with its short name for why. */
/** Kavri did not answer, or something in front of it did. Trying again can help. */
export class UnreachableError extends Error {}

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
  /** The server requires it, so nothing else works until it is on. */
  needsTwoFactor: boolean;
  /** Which release the server is. Null when it was built from source. */
  release: string | null;
  /** The calendar whose meetings are offered for gaps. */
  calendar: { host: string; titles: boolean } | null;
  /** The GitHub account whose merged pull requests are shown. */
  github: { login: string } | null;
  recoveryCodesLeft: number;
}
/** For everyone on the server. */
export interface ServerSettings {
  currency: string;
  requireTwoFactor: boolean;
  /** Ask GitHub once a day whether there is a newer release. */
  lookForUpdates: boolean;
}
export interface UpdateStatus {
  release: string | null;
  newer: { release: string; url: string } | null;
  failed: boolean;
}
export interface Meeting extends Range {
  /** Only if the person turned names on. */
  title?: string;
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
  /** The second folder, or null when none is set. */
  copy: { last: number | null; failed: boolean; sameDisk: boolean } | null;
}
export interface Person {
  id: string;
  name: string;
  email: string;
  role: string;
  status: "invited" | "active" | "disabled";
  twoFactor: boolean;
  createdAt: number;
  /** Never your own account. Only an owner may change owners and admins. */
  mayChange: boolean;
}
export interface PersonChange {
  id: number;
  at: number;
  byName: string;
  personId: string;
  personName: string;
  action: string;
  detail: string;
}
export interface FieldChange {
  field: string;
  from?: string;
  to?: string;
}
export interface AuditEvent {
  id: number;
  at: number;
  /** Null for the command line, and for someone who could not sign in. */
  byId: string | null;
  byName: string;
  via: "web" | "command";
  area: string;
  action: string;
  personId: string | null;
  about: string;
  detail: string;
  changes: FieldChange[];
}
export interface PersonDetails {
  person: Person;
  devices: { id: string; name: string; createdAt: number }[];
  changes: PersonChange[];
}
/** Names of what is probably one repo, and the project that has it under another name, if one does. */
export interface RepoMatch {
  repos: string[];
  projectId: string | null;
}
export interface Passkey {
  id: string;
  name: string;
  /** The web address it works at. */
  site: string;
  createdAt: number;
  usedAt: number | null;
}

/** A merged pull request, only ever shown beside time. */
export interface MergedPull {
  issue: string;
  key: string;
  at: number;
  title: string;
  url: string;
}

export interface Device {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number | null;
  /** The last time or timer it recorded, and whether it did so on most days before that. */
  lastRecordedAt: number | null;
  regular: boolean;
  /** Set for an AI agent. */
  agent: { id: string; forPerson: boolean; expiresAt: number } | null;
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
  membersOnly?: boolean;
  memberIds?: string[];
  rate?: Rate;
  billable?: boolean;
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

  changePassword(current: string, password: string, code?: string) {
    return this.#send("POST", "/v1/me/password", { current, password, ...(code && { code }) });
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

  setCalendar(changes: { url?: string; titles?: boolean }) {
    return this.#send<Me>("PUT", "/v1/me/calendar", changes);
  }

  removeCalendar() {
    return this.#send<Me>("DELETE", "/v1/me/calendar");
  }

  passkeys() {
    return this.#send<{ passkeys: Passkey[] }>("GET", "/v1/me/passkeys");
  }

  startPasskey(password: string, code?: string) {
    return this.#send<PublicKeyCredentialCreationOptionsJSON>("POST", "/v1/me/passkeys/options", { password, ...(code && { code }) });
  }

  addPasskey(name: string, credential: unknown) {
    return this.#send<Passkey>("POST", "/v1/me/passkeys", { name, credential });
  }

  removePasskey(id: string) {
    return this.#send("DELETE", `/v1/me/passkeys/${encodeURIComponent(id)}`);
  }

  startPasskeySignIn() {
    return this.#send<PublicKeyCredentialRequestOptionsJSON>("POST", "/v1/auth/passkey/options", {});
  }

  signInWithPasskey(credential: unknown) {
    return this.#send<Me>("POST", "/v1/auth/passkey", { credential });
  }

  setGithub(token: string) {
    return this.#send<Me>("PUT", "/v1/me/github", { token });
  }

  removeGithub() {
    return this.#send<Me>("DELETE", "/v1/me/github");
  }

  mergedPulls({ start, end }: Range) {
    return this.#send<{ pulls: MergedPull[]; failed: boolean }>("GET", `/v1/github/merged?from=${start}&to=${end}`);
  }

  issueTitle(issue: string) {
    return this.#send<{ issue: string; title: string }>("GET", `/v1/github/issue?issue=${encodeURIComponent(issue)}`);
  }

  meetings({ start, end }: Range, timeZone: string) {
    return this.#send<{ meetings: Meeting[]; failed: boolean }>("GET", `/v1/meetings?${new URLSearchParams({ from: String(start), to: String(end), timeZone })}`);
  }

  updates() {
    return this.#send<UpdateStatus>("GET", "/v1/updates");
  }

  serverSettings() {
    return this.#send<ServerSettings>("GET", "/v1/settings");
  }

  changeServer(changes: Partial<ServerSettings>) {
    return this.#send<ServerSettings>("PUT", "/v1/settings", changes);
  }

  backups() {
    return this.#send<Backups>("GET", "/v1/backups");
  }

  devices() {
    return this.#send<{ devices: Device[] }>("GET", "/v1/devices");
  }

  addDevice(name: string, agent?: { forPerson: boolean; days: number }) {
    return this.#send<{ device: Device; token: string }>("POST", "/v1/devices", { name, ...(agent && { agent }) });
  }

  /** What a device that asks to be connected calls itself. */
  deviceRequest(code: string) {
    return this.#send<{ name: string }>("GET", `/v1/devices/requests/${encodeURIComponent(code)}`);
  }

  answerDevice(code: string, allow: boolean, name?: string) {
    return this.#send("POST", `/v1/devices/requests/${encodeURIComponent(code)}`, { allow, ...(name && { name }) });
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

  person(id: string) {
    return this.#send<PersonDetails>("GET", `/v1/people/${encodeURIComponent(id)}`);
  }

  peopleChanges() {
    return this.#send<{ changes: PersonChange[] }>("GET", "/v1/people/changes");
  }

  /** `filter` is the part of the address after the question mark. */
  audit(filter: string) {
    return this.#send<{ events: AuditEvent[]; more: boolean }>("GET", `/v1/audit?${filter}`);
  }

  deletePerson(id: string) {
    return this.#send("DELETE", `/v1/people/${encodeURIComponent(id)}`);
  }

  signOutPerson(id: string) {
    return this.#send("POST", `/v1/people/${encodeURIComponent(id)}/sign-out`);
  }

  removeDeviceOf(id: string, deviceId: string) {
    return this.#send("DELETE", `/v1/people/${encodeURIComponent(id)}/devices/${encodeURIComponent(deviceId)}`);
  }

  setProjectsOf(id: string, projectIds: readonly string[]) {
    return this.#send("PUT", `/v1/people/${encodeURIComponent(id)}/projects`, { projectIds });
  }

  changePerson(id: string, changes: { name?: string; email?: string; role?: string; disabled?: boolean }) {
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

  /** Says what many entries are for, 500 at most. Each gets exactly these links. */
  linkEntries(entries: readonly ({ id: string; automatic?: boolean } & Links)[]) {
    return this.#send<{ changed: number; skipped: { id: string; reason: "locked" | "missing" }[] }>("POST", "/v1/entries/links", { entries });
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

  remove(kind: Kind, id: string) {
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
    return this.#send<{ people: PersonHours[]; plans: Plan[] }>("GET", `/v1/plans?from=${from}&to=${to}`);
  }

  setPlan(plan: Plan) {
    return this.#send("PUT", "/v1/plans", plan);
  }

  setHours(id: string, hours: { weeklyHours: number }) {
    return this.#send("PUT", `/v1/people/${encodeURIComponent(id)}/hours`, hours);
  }

  async #send<T>(method: string, path: string, body?: object, again = true): Promise<T> {
    const unreachable = () => {
      throw new UnreachableError("Could not reach the server. Check that it is running, then try again.");
    };
    const response = await fetch(path, {
      method,
      ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000),
    }).catch(unreachable);
    // The connection can also end in the middle of an answer, which must not pass for an empty one.
    const text = await response.text().catch(unreachable);
    const reply = parsed(text);
    if (reply === undefined && response.status !== 204) {
      throw new UnreachableError(
        response.ok
          ? "Something other than Kavri answered, such as a sign-in page in front of it. Reload the page to see it."
          : `The server answered with an error (${response.status}).`,
      );
    }
    if (reply?.error?.code === "unauthorized") {
      // Asked once more, since signing in from another tab ends the sign-in this request was sent with.
      // The server refuses before it does anything, so nothing can happen twice.
      if (again) return this.#send(method, path, body, false);
      throw new SignedOutError("You were signed out. Sign in again.");
    }
    // Turned on for everyone while this page was open. Signing in again leads to setting it up.
    if (reply?.error?.code === "two_factor_needed") throw new SignedOutError(reply.error.message);
    if (!response.ok) {
      throw new RefusedError(reply?.error?.message ?? `The server answered with an error (${response.status}).`, reply?.error?.code ?? "");
    }
    return reply as T;
  }
}

/** Undefined for an answer without a body, or one from a proxy that is not JSON. */
function parsed(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** crypto.randomUUID is missing on plain HTTP, which is how the page loads over a VPN. */
export function newId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
