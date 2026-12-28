# What was missing, and what was built

Written on Dec 24, 2026. It lists what Kavri lacked after the web app was polished. Items 1 to 19 are built. The two-week trial they waited for was dropped the same day, by Zach. `docs/spec.md` stays the source of truth.

| # | Item | Status |
| --- | --- | --- |
| 0 | Release what is built, and update the hosted server | To do |
| 1 | Warn about time that ran too long | Built |
| 2 | Edit and delete notes, tidy commits | Built |
| 3 | Browser tests in the repo | Built |
| 4 | Backups that leave the machine | Built |
| 5 | Find entries and change many at once | Built |
| 6 | Access limits | Built |
| 7 | Recording outside VS Code | Calendar and browser extension built. The desktop app stays in phase 3 |
| 8 | Rates and billable time | Built, without invoices |
| 9 | Managing people, and the Admin role | Built |
| 10 | Say why a session ended | Built |
| 11 | Say when recording stopped working | Built |
| 12 | Test that a backup can be restored | Built |
| 13 | Weekly summary | Built |
| 14 | MCP server for AI agents | Built. Tried with Claude Code only as far as connecting |
| 15 | GitHub issues and pull requests | Built. Not tried with a real GitHub account |
| 16 | Browser extension | Built. Not tried in daily use |
| 17 | Passkeys | Built. Not tried with a real fingerprint reader or behind Traefik |
| 18 | Ready-made downloads | Built. The workflow has not run on GitHub yet |
| 19 | Update notice | Built |

Left out on purpose: invoices, the Reporting role, workspaces, sharing levels, and phone apps. They are for teams or clients that Kavri does not have.

## 0. Release

Commit the work in the tree, publish a release, and update the hosted server. The copy of each backup also needs the new `deploy/compose.yaml` there.

## 1. Warn about time that ran too long

**Status: built.** Recorded time of 5 hours or more without a break says "Long: check this" in the day list and "Long" in the calendar, as do a running timer and its browser tab. Edit and Split are beside it, and "Time is right" in its menu settles it.

- Long time is still accepted by itself. Zach had already decided that only a project that needs review asks a person to accept anything.
- The limit is `LONG_MS` in `packages/core/src/review.ts`. Look at it again after some real use.
- It only looks at single stretches. Time that ran on while the branch changed is several stretches, and is not pointed out.

## 2. Edit and delete notes, tidy commits

**Status: built.** Notes have Edit and Delete in the day list, and commits have Delete, each with undo. Changes are `edit`, `remove`, and `restore` marks, so a retry changes nothing.

- An amended commit is recognised without a new extension: git keeps the author time when a message is changed, so a later commit for the same repo and moment takes the earlier one's place.
- Commits that reach the server together were all in the log, so they all show. That keeps two commits made in the same second, and means both show if a device was offline for the commit and its amendment.

## 3. Browser tests in the repo

**Status: built.** `npm run test:browser` runs `e2e/` in Chromium, and CI runs it too. Each test has its own server in memory on a free port, at a fixed moment. A test fails if the page throws or logs an error.

It covers every page at desktop, phone, and dark sizes, most dialogs, and on the timesheet: accept all, edit, split, delete, undo, long time, notes, commits, and keys.

## 4. Backups that leave the machine

`KAVRI_BACKUP_COPY` names a second folder, which the host connects from another disk or computer. Each daily backup is copied there, read back, and compared. Settings shows the last copy, and says when the folder is on the same disk as the backups.

- A folder, not a tool such as rclone, so that Kavri holds no sign-in for another computer.
- A failed copy counts as a failed backup: nothing old is deleted that day.
- Not tried yet: restoring from the copy on another machine. The tests do it on one.

## 5. Find entries and change many at once

"Every entry" in Reports finds entries by words, project, or work type. The chosen ones can be given a project, task, or work type together, with one undo. Entries in a submitted week are left out, and the page says how many.

## 6. Access limits

- Device tokens only add, and read the last two days, so the sidebar and the CLI work as before.
- Owners can require two-factor sign-in of everyone.
- A project can be limited to its members. Others do not see it, its tasks, or its client.

## 7. Recording outside VS Code

Each person can add the secret address of a calendar. Meetings that are over are offered in the Day view, where there is no time yet. They never count by themselves, and their names are off by default.

## 8. Rates and billable time

Projects have an hourly rate with a history, work types are billable or not, and Reports and the export show amounts. Only owners and admins see rates. There are no invoices.

## 9. Managing people

Admins manage users, projects, and reviews. Owners also manage admins and the server. Each person has a page under Team for their details, sign-in, projects, and devices, and what was changed is listed with who did it.

## 10 to 13. Trust in what is recorded

- A gap, or a row that starts for no visible reason, says why: paused, timers only, a skipped repo, VS Code closed, or away.
- The timesheet says when a device that recorded on most days has been quiet for 2 weekdays. Only its own person sees that.
- `check-backup` restores the newest backup, and its copy, into a temporary place.
- From Monday the timesheet shows last week in short, with a link to it as text.

## 14. AI agents

`kavri mcp` lets an agent read the time, use timers, and add notes, with a token of its own that ends by itself. What it records is agent time. `docs/spec.md` has the rules.

## 15. GitHub

A task can point to an issue or pull request, and merged pull requests show beside the day. Both use a token that each person adds for themselves.

## 16. Browser extension

`apps/browser` records the sites a person adds, by repo or by the site's name. To try in real use: whether breaks come out right, mainly on Linux, where the browser may not know when the computer was last used.

## 17. Passkeys

People can sign in with a fingerprint, face, or screen lock, beside their password.

## 18 and 19. Downloads and updates

Each release gets the VS Code extension, the browser extension, and the `kavri` command for Linux and Windows. On a Mac it needs Node, since GitHub had no free Macs to build on. They share the server's version, so each can tell from the server alone whether it is old. The server asks GitHub about newer releases only if an owner turns that on.

The browser extension goes to the Chrome Web Store, and Mozilla signs it for Firefox, once their accounts are set up: see [stores.md](stores.md). The `kavri` command is not signed, so Windows may warn about it.
