import { clock } from "./format.js";
import type { AuditEvent, FieldChange } from "./api.js";
import { roleName } from "./work.js";

export const AREAS: Record<string, string> = {
  people: "People",
  account: "Sign-in and security",
  devices: "Devices",
  work: "Clients, projects, and work types",
  tasks: "Tasks",
  review: "Review",
  plans: "Planned hours",
  server: "Server",
};

const whose = (person: string) => (person === "them" ? "their" : `${person}'s`);
const ACCOUNT: Record<string, (person: string, detail: string) => string> = {
  added: (person, role) => `added ${person} as ${roleName(role)}`,
  name: (person, before) => person === "them" ? `changed their name, which was ${before}` : `renamed ${before} to ${person}`,
  email: (person) => `changed ${whose(person)} email`,
  role: (person, role) => `made ${person} ${role === "user" ? "a User" : `an ${roleName(role)}`}`,
  off: (person) => `turned off ${whose(person)} account`,
  on: (person) => `turned on ${whose(person)} account`,
  link: (person) => `made a password link for ${person}`,
  two_factor_off: (person) => `turned off two-factor for ${person}`,
  signed_out: (person) => `signed out ${person} everywhere`,
  device_removed: (person, device) => `removed ${whose(person)} device ${device}`,
  projects: (person) => `changed ${whose(person)} projects`,
  deleted: (person, what) => (what === "time" ? `deleted ${person} and all their time` : `deleted ${person}, who never joined`),
};

/** What was done to an account. `person` is "them" on that person's own page. */
export const accountText = (action: string, person: string, detail: string) => ACCOUNT[action]?.(person, detail) ?? action.replaceAll("_", " ");

/** What a person did about themselves, or their own devices. */
const OWN: Record<string, (detail: string) => string> = {
  signed_in: (how) => `signed in${how ? ` with a ${how}` : ""}`,
  signed_out: () => "signed out",
  password_changed: (how) => `changed their password${how ? ` ${how}` : ""}`,
  two_factor_on: () => "turned on two-factor",
  two_factor_off: () => "turned off two-factor",
  recovery_codes: () => "made new recovery codes",
  passkey_added: (name) => `added the passkey ${name}`,
  passkey_removed: (name) => `removed the passkey ${name}`,
  exported: () => "downloaded their own data",
  device_added: (name) => `added the device ${name}`,
  agent_added: (name) => `added ${name}, a device for an AI agent`,
  device_renamed: (names) => `renamed a device from ${names}`,
  device_removed: (name) => `removed the device ${name}`,
};

const KINDS: Record<string, string> = { client: "client", project: "project", work_type: "work type", task: "task" };

/** Who did it and what, as one sentence. What changed in detail is beside it. */
export function sayEvent({ byId, byName, via, area, action, personId, about, detail, changes }: AuditEvent): { who: string; what: string } {
  const who = via === "command" ? "The command line" : byName || "Someone";
  const say = (what: string) => ({ who, what });
  if (action === "sign_in_failed") return say(`failed to sign in as ${about}: ${detail}`);
  if (area === "people") return say(accountText(action, personId !== null && personId === byId ? "them" : about, detail));
  if (area === "account") return say(OWN[action]?.(detail) ?? action.replaceAll("_", " "));
  if (area === "devices") return say(`${OWN[action]?.(detail) ?? action.replaceAll("_", " ")}${via === "command" && about ? ` for ${about}` : ""}`);
  if (area === "work" || area === "tasks") {
    const [, kind = "", verb = ""] = /^(.+)_(added|changed|deleted)$/.exec(action) ?? [];
    const archived = changes.find(({ field }) => field === "archived");
    if (verb === "changed" && archived && changes.length === 1) return say(`${archived.to === "yes" ? "archived" : "brought back"} the ${KINDS[kind] ?? kind} ${about}`);
    return say(`${verb || action} the ${KINDS[kind] ?? kind} ${about}`);
  }
  if (area === "review") {
    const words: Record<string, string> = { submitted: "submitted", taken_back: "took back", reviewed: `reviewed time of ${about}:`, returned: `sent back time of ${about}:` };
    return say(`${words[action] ?? action} ${detail}`);
  }
  if (action === "planned") return say(`planned hours for ${about}: ${detail}`);
  if (action === "weekly_hours") return say(`changed the hours ${about} works in a week`);
  if (action === "audit_exported") return say(`exported the audit log, ${detail}`);
  if (action === "restored") return say("restored a backup. Anything after it is gone, from this log too");
  if (action === "secrets_forgotten") return say("removed all secrets, since their key was lost: two-factor, GitHub tokens, and calendar addresses");
  if (area === "server" && action === "changed") return say("changed the server settings");
  return say(`${action.replaceAll("_", " ")} ${detail}`.trim());
}

export const changeText = ({ field, from, to }: FieldChange) => (to === undefined ? `${field} changed` : from ? `${field}: ${from} → ${to || "none"}` : `${field}: ${to || "none"}`);

export const timeText = (at: number) => clock.format(at);
