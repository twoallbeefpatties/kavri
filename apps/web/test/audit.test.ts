import { expect, it } from "vitest";
import type { AuditEvent } from "../src/api.js";
import { changeText, sayEvent } from "../src/audit-text.js";

const event = (area: string, action: string, more: Partial<AuditEvent> = {}): AuditEvent => ({
  id: 1, at: 0, byId: "a", byName: "Ada", via: "web", area, action, personId: null, about: "", detail: "", changes: [], ...more,
});
const say = (...args: Parameters<typeof event>) => {
  const { who, what } = sayEvent(event(...args));
  return `${who} ${what}`;
};

it("says each kind of event as a sentence", () => {
  const sam = { personId: "s", about: "Sam" };
  expect(say("people", "added", { ...sam, detail: "user" })).toBe("Ada added Sam as User");
  expect(say("people", "off", sam)).toBe("Ada turned off Sam's account");
  expect(say("people", "name", { personId: "a", about: "Ada", detail: "Adah" })).toBe("Ada changed their name, which was Adah");
  expect(say("people", "link", { ...sam, byId: null, byName: "", via: "command" })).toBe("The command line made a password link for Sam");
  expect(say("account", "sign_in_failed", { ...sam, byId: null, byName: "", detail: "wrong password" })).toBe("Someone failed to sign in as Sam: wrong password");
  expect(say("account", "signed_in", { detail: "passkey" })).toBe("Ada signed in with a passkey");
  expect(say("devices", "device_added", { detail: "laptop" })).toBe("Ada added the device laptop");
  expect(say("work", "work_type_deleted", { about: "Design" })).toBe("Ada deleted the work type Design");
  expect(say("work", "project_changed", { about: "Site", changes: [{ field: "archived", from: "no", to: "yes" }] })).toBe("Ada archived the project Site");
  expect(say("tasks", "task_changed", { about: "SITE-1 Fix", changes: [{ field: "name", from: "a", to: "b" }] })).toBe("Ada changed the task SITE-1 Fix");
  expect(say("review", "returned", { ...sam, detail: "Site, week of 2026-01-05" })).toBe("Ada sent back time of Sam: Site, week of 2026-01-05");
  expect(say("plans", "weekly_hours", sam)).toBe("Ada changed the hours Sam works in a week");
  // One from a newer server still reads as something.
  expect(say("later", "did_a_thing", { detail: "x" })).toBe("Ada did a thing x");
});

it("says what a field was and is", () => {
  expect(changeText({ field: "name", from: "a", to: "b" })).toBe("name: a → b");
  expect(changeText({ field: "client", from: "Acme", to: "" })).toBe("client: Acme → none");
  expect(changeText({ field: "client", from: "", to: "Acme" })).toBe("client: Acme");
  expect(changeText({ field: "contact" })).toBe("contact changed");
});
