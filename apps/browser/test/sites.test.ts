import type { TimerTask } from "@kavri/core";
import { describe, expect, it } from "vitest";
import { isServer, labelOf, readSite, suggestSite, suggestTask, type Site } from "../src/sites.js";

const github: Site = { host: "github.com", path: "", repos: true };
const docs: Site = { host: "docs.example.com", path: "", repos: false };

describe("labels", () => {
  it.each([
    ["https://github.com/Acme/Site/pull/12/files?w=1#diff", "github.com/acme/site"],
    ["https://github.com/acme/site", "github.com/acme/site"],
    ["https://docs.example.com/secret/plan?token=abc#part", "docs.example.com"],
  ])("records %s as %s", (address, label) => {
    expect(labelOf(address, [github, docs])).toBe(label);
  });

  it.each([
    undefined,
    "",
    "https://github.com/",
    "https://github.com/pulls",
    "https://github.com/settings/profile",
    "https://github.com/orgs/acme/people",
    "https://gist.github.com/acme/123",
    "https://github.com.example.net/acme/site",
    "https://example.com/?next=https://github.com/acme/site",
    "https://me:secret@github.com/acme/site",
    "chrome://settings",
    "file:///home/me/github.com/acme/site",
  ])("leaves out %s", (address) => {
    expect(labelOf(address, [github, docs])).toBeUndefined();
  });

  it("stays inside the part of a site that was chosen", () => {
    const acme = { ...github, path: "/Acme" };
    expect(labelOf("https://github.com/acme/site/pulls", [acme])).toBe("github.com/acme/site");
    expect(labelOf("https://github.com/acme-other/site", [acme])).toBeUndefined();
    expect(labelOf("https://github.com/me/app", [acme])).toBeUndefined();
  });

  it("lets the narrowest choice decide", () => {
    const wiki = { host: "docs.example.com", path: "/wiki", repos: false };
    expect(labelOf("https://docs.example.com/wiki/page", [docs, wiki])).toBe("docs.example.com/wiki");
    expect(labelOf("https://docs.example.com/other", [docs, wiki])).toBe("docs.example.com");
  });

  it("finds a GitLab project in groups of any depth, and does not take a group for one", () => {
    const own = { host: "gitlab.example.com", path: "", repos: true };
    expect(labelOf("https://gitlab.example.com/a/b/app/-/merge_requests/1", [own])).toBe("gitlab.example.com/a/b/app");
    expect(labelOf("https://gitlab.example.com/a/b", [own])).toBeUndefined();
    expect(labelOf("https://gitlab.example.com/-/profile", [own])).toBeUndefined();
  });
});

describe("choosing a site", () => {
  it("reads what people type or paste", () => {
    expect(readSite(" GitHub.com/acme/ ")).toEqual({ host: "github.com", path: "/acme", origin: "https://github.com/*" });
    expect(readSite("http://localhost:4170")).toEqual({ host: "localhost", path: "", origin: "http://localhost/*" });
  });

  it("refuses what is not one website", () => {
    for (const text of ["", "*.com", "https://*/", "javascript:alert(1)", "ftp://example.com", "https://a:b@example.com"]) {
      expect(readSite(text), text).toBeUndefined();
    }
  });

  it("suggests the owner of a repo, and only the name of any other site", () => {
    expect(suggestSite("https://github.com/acme/site/pull/3")).toBe("github.com/acme");
    expect(suggestSite("https://github.com/notifications")).toBe("github.com");
    expect(suggestSite("https://docs.example.com/a/b")).toBe("docs.example.com");
    expect(suggestSite("chrome://settings")).toBeUndefined();
  });
});

describe("suggesting a task", () => {
  const task = (key: string): TimerTask => ({ id: key, key, name: "x", column: "doing", projectName: "x", repos: [], mine: true });
  const tasks = [task("BOOK-1"), task("BOOK-12")];

  it("finds the key in a title or a branch, and only the whole of it", () => {
    expect(suggestTask("BOOK-12: fix totals", tasks)?.key).toBe("BOOK-12");
    expect(suggestTask("https://github.com/acme/site/tree/book-1-start", tasks)?.key).toBe("BOOK-1");
    expect(suggestTask("BOOK-123 and NOTEBOOK-1", tasks)).toBeUndefined();
  });
});

it("knows the pages of the Kavri server", () => {
  const server = "https://time.example.com";
  expect(isServer("https://time.example.com/#timesheet", server)).toBe(true);
  expect(isServer("https://time.example.com.evil.net/", server)).toBe(false);
  expect(isServer("https://example.com/", server)).toBe(false);
  expect(isServer("not an address", server)).toBe(false);
  expect(isServer(undefined, server)).toBe(false);
  expect(isServer("https://time.example.com/", undefined)).toBe(false);
});

it("leaves out pages that only look like a repo", () => {
  const sites = ["github.com", "codeberg.org", "bitbucket.org"].map((host) => ({ host, path: "", repos: true }));
  for (const page of ["github.com/advisories/GHSA-1", "github.com/copilot/c/1", "codeberg.org/user/settings", "codeberg.org/explore/repos", "bitbucket.org/acme/workspace/projects/X"]) {
    expect(labelOf(`https://${page}`, sites)).toBeUndefined();
  }
  expect(labelOf("https://codeberg.org/me/app/issues", sites)).toBe("codeberg.org/me/app");
});
