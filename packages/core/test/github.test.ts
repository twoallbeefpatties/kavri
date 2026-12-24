import { expect, it } from "vitest";
import { issueInBranch, issueUrl, parseIssue } from "../src/index.js";

it("reads an issue however it is written, and nothing else", () => {
  for (const text of ["me/app#12", " https://github.com/me/app/issues/12 ", "github.com/me/app/pull/12/files", "https://github.com/me/app/issues/12#issuecomment-1"]) {
    expect(parseIssue(text)).toBe("me/app#12");
  }
  for (const text of ["", "12", "#12", "me/app", "me/app#0", "https://example.com/me/app/issues/12", "https://github.com.evil.com/me/app/issues/1", "javascript:alert(1)//me/app#1"]) {
    expect([text, parseIssue(text)]).toEqual([text, undefined]);
  }
  expect(issueUrl("me/app#12")).toBe("https://github.com/me/app/issues/12");
});

it("finds the issue that a branch was made from", () => {
  const key = "github.com/Me/app";
  expect(issueInBranch({ key, branch: "12-fix-rounding" })).toBe("me/app#12");
  expect(issueInBranch({ key, branch: "fix/12-rounding" })).toBe("me/app#12");
  for (const context of [{ key }, { key, branch: "main" }, { key, branch: "v12-fix" }, { key: "gitlab.com/me/app", branch: "12-fix" }]) {
    expect(issueInBranch(context)).toBeUndefined();
  }
});
