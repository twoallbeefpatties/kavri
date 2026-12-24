import { expect, it } from "vitest";
import { normalizeGitRemote } from "../src/index.js";

it.each([
  "https://github.com/Owner/Repo.git",
  "https://github.com/owner/repo/",
  "git@github.com:owner/repo.git",
  "ssh://git@github.com:22/owner/repo.git",
  "https://user:secret-token@github.com/owner/repo.git",
  "https://user:p@ss@github.com/owner/repo.git?token=secret#x",
])("matches every form of one repo: %s", (remote) => {
  expect(normalizeGitRemote(remote)).toBe("github.com/owner/repo");
});

it("keeps case on other hosts", () => {
  expect(normalizeGitRemote("git@Git.Example.com:Team/App.git")).toBe("git.example.com/Team/App");
});

it.each(["", "/home/me/repo", "../repo", "C:\\code\\repo", "C:/code/repo", "file:///home/me/repo", "https://"])(
  "ignores local or unreadable remotes: %s",
  (remote) => {
    expect(normalizeGitRemote(remote)).toBeUndefined();
  },
);
