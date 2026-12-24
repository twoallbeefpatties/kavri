import { expect, it } from "vitest";
import { folderContext, repoContext } from "../src/context.js";

const repo = { folder: "app", branch: "main" };

it("prefers origin and removes credentials", () => {
  expect(
    repoContext({
      ...repo,
      remotes: [
        { name: "fork", url: "git@github.com:me/app.git" },
        { name: "origin", url: "https://user:secret@github.com/Owner/App.git" },
      ],
    }),
  ).toEqual({ key: "github.com/owner/app", branch: "main" });
});

it("uses another remote when origin cannot be read", () => {
  const remotes = [
    { name: "origin", url: "/srv/git/app" },
    { name: "none", url: undefined },
    { name: "fork", url: "git@github.com:me/app.git" },
  ];
  expect(repoContext({ ...repo, remotes }).key).toBe("github.com/me/app");
});

it("falls back to the folder name, never a path", () => {
  expect(repoContext({ ...repo, remotes: [{ name: "origin", url: "/Users/me/secret/app" }] })).toEqual({
    key: "local/app",
    branch: "main",
  });
  expect(folderContext("notes")).toEqual({ key: "local/notes" });
});

it("leaves the branch out when none is checked out, and fits the server's limits", () => {
  expect(repoContext({ ...repo, branch: undefined, remotes: [] })).toEqual({ key: "local/app" });
  const long = repoContext({ folder: "f".repeat(600), branch: "b".repeat(600), remotes: [] });
  expect([long.key.length, long.branch?.length]).toEqual([500, 500]);
});
