import { expect, it } from "vitest";
import { CommitGate, emailIn, ownCommits } from "../src/commits.js";

const commit = (hash: string, more: object = {}) => ({
  hash,
  message: "Fix the form\n\nLong story with details",
  authorEmail: "me@example.com",
  authorDate: new Date(10_000),
  commitDate: new Date(10_000),
  ...more,
});

it("keeps only the person's own new commits, and only their first line", () => {
  const log = [
    commit("a"),
    commit("b", { authorEmail: "Me@Example.com", authorDate: new Date(3_000) }),
    commit("theirs", { authorEmail: "ann@example.com" }),
    commit("old", { commitDate: new Date(8_000) }),
    commit("empty", { message: "\n" }),
  ];
  expect(ownCommits(log, "me@example.com", 10_900)).toEqual([
    { id: "a", at: 10_000, subject: "Fix the form" },
    { id: "b", at: 3_000, subject: "Fix the form" },
  ]);
  expect(ownCommits([commit("long", { message: "x".repeat(300) })], "me@example.com", 0)[0]!.subject).toHaveLength(200);
});

it("reads the address git would use", () => {
  expect(emailIn("Ann <Lee> <ann@example.com> 1766577600 -0500\n")).toBe("ann@example.com");
  expect(emailIn("nobody")).toBeUndefined();
});

it("never sends a commit later that was made while this was off", () => {
  const gate = new CommitGate();
  const [secret, next] = [{ id: "a", at: 1_000, subject: "secret" }, { id: "b", at: 2_000, subject: "next" }];
  expect(gate.pass([secret], false)).toEqual([]);
  expect(gate.pass([next, secret], true)).toEqual([next]);
  expect(gate.pass([{ ...secret, id: "rebased" }, next], true)).toEqual([next]);
});
