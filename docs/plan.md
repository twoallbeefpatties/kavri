# What is missing, and in what order

Written on Dec 24, 2026, after the web app was polished and before the two-week trial. It lists what Kavri still lacks, what each item would take, and what has to be decided first. Items 1 to 3 are built, and the rest waits for the trial. `docs/spec.md` stays the source of truth: where an item needs a rule or a link to change, the spec changes first.

## Order

| # | Item | When | Size | Needs a decision first |
| --- | --- | --- | --- | --- |
| 0 | Release what is built and run the trial | Now | Small | No |
| 1 | Warn about time that ran too long | **Built** | Small | Settled |
| 2 | Edit and delete notes, tidy commits | **Built** | Medium | Settled |
| 3 | Browser tests in the repo | **Built** | Medium | No |
| 4 | Backups that leave the machine | v1, after the trial | Medium | Yes: where the copy goes |
| 5 | Find entries and change many at once | v1, after the trial | Medium | No |
| 6 | Access limits | v1 and phase 2 | Large | Yes: what a device token may do |
| 7 | Recording outside VS Code | Phase 2 and 3 | Large | Yes: a calendar feed is not in the spec |
| 8 | Rates and billable time | Not planned | Medium | Yes: the spec leaves it out |

Items 1 and 2 come first because they affect whether the trial's numbers can be trusted. Items 4 to 8 are v1 or later, and the project's own rule holds them until the trial passes.

## 0. Release what is built and run the trial

The riskiest assumption is still untested: that automatic sessions are accurate enough to trust. Recorded time is now accepted by itself (decided Dec 24, 2026), so the trial is the only check on it.

- Commit the work in the tree, publish v0.1.2, and update the hosted server.
- Use it for two weeks and look over each day, as the spec's decision table asks.
- Check the four boxes in the spec's "Prototype" section at the end.

**Done when** the two-week check is filled in, pass or fail.

## 1. Warn about time that ran too long

**Status: built.** Recorded time of 5 hours or more without a break says "Long: check this" in the day list and "Long" in the calendar, as do a running timer and its browser tab. Edit and Split are beside it, and "Time is right" in its menu settles it.

- Long time is still accepted by itself. Zach had already decided that only a project that needs review asks a person to accept anything.
- The limit is `LONG_MS` in `packages/core/src/review.ts`. Look at it again with the trial's data.
- It only looks at single stretches. Time that ran on while the branch changed is several stretches, and is not pointed out.

## 2. Edit and delete notes, tidy commits

**Status: built.** Notes have Edit and Delete in the day list, and commits have Delete, each with undo. Changes are `edit`, `remove`, and `restore` marks, so a retry changes nothing.

- An amended commit is recognised without a new extension: git keeps the author time when a message is changed, so a later commit for the same repo and moment takes the earlier one's place.
- Commits that reach the server together were all in the log, so they all show. That keeps two commits made in the same second, and means both show if a device was offline for the commit and its amendment.

## 3. Browser tests in the repo

**Status: built.** `npm run test:browser` runs `e2e/` in Chromium, and CI runs it too. Each test has its own server in memory on a free port, at a fixed moment. A test fails if the page throws or logs an error.

It covers every page at desktop, phone, and dark sizes, most dialogs, and on the timesheet: accept all, edit, split, delete, undo, long time, notes, commits, and keys.

## 4. Backups that leave the machine

**Problem.** Backups are encrypted only when `KAVRI_BACKUP_PASSWORD` is set, and they sit beside the database. One lost disk loses both.

**Proposal.**

- After each daily backup, copy it to a second place and record whether that worked.
- The Backups card in Settings shows the last copy and whether it worked, as it does for the backup itself.
- The README says plainly that a backup without a password is readable, and how to set one.

**Rules to keep.**

- The web app only shows whether backups work. It never reads or downloads one.
- `backup.ts` must not open the database through `Store`.
- Old activity is never deleted on a day the backup failed. Decide whether a failed copy counts as a failed backup.

**Decide first.** Where the copy goes: a second folder that the host mounts from elsewhere, or a tool such as rclone run by the server. A folder is simpler and keeps credentials out of Kavri.

**Done when** a restore from the copy alone, on another machine, brings back everyone's time.

## 5. Find entries and change many at once

**Problem.** Entries are fixed one at a time. Moving a month of time to another project, or finding every entry on a branch, is not possible.

**Proposal.**

- The "Every entry" tab in Reports gets filters (repo or label, branch, project, task, work type, text in the label) and checkboxes.
- Selected entries can be given a project, task, or work type together, with one Undo for the lot.

**Rules to keep.**

- Submitted time is locked: check `isLocked` or `lockedOn` and say which entries were skipped.
- Save links through `work.settle`. Changing a link is not a correction.
- A task sets the project of its time.

**Done when** fifty entries move to another project in one action, one Undo puts them back, and entries in a submitted week are skipped with a message.

## 6. Access limits

**Problem.** Three known gaps: a device token can read and change all of its person's time, everyone signed in sees every client, project, task, and person, and an owner cannot require two-factor.

**Proposal, in this order.**

1. Device tokens that can only add: events, marks, and `GET /v1/timer-tasks`. Reading and changing time needs the web sign-in.
2. Owners can require two-factor of everyone.
3. Project members, so names are seen only by people on the project. This is the largest piece and belongs with sharing in phase 2.

**Rules to keep.**

- Check permissions with `permissionsOf`, not role names. `VISIBLE` in `work.ts` stays the only place that decides what an owner sees.
- Any new way to sign in or set a password calls `checkCode`.
- A start whose task is gone is still saved. Never refuse recorded time over a link.

**Decide first.** Whether the CLI and the VS Code sidebar may keep reading time. Both show today's time now, so an add-only token would take that away or need a second, narrower read.

**Done when** each step has tests with two people, and a stolen device token cannot read or change earlier time.

## 7. Recording outside VS Code

**Problem.** Meetings, calls, reading, terminal work, and other editors look like being away. Each has to be added by hand, and each counts as a correction.

**What the spec already plans.** A browser extension in phase 2 and a desktop app with idle detection across apps in phase 3. Those stay where they are.

**New idea, not in the spec.** A read-only calendar feed. A meeting that falls in a gap is offered as a way to fill it ("Count as meeting"), next to the choices the day list already gives for a gap. It is never turned into time by itself.

**Rules to keep.**

- A meeting's title is like a window title: off by default, and never sent anywhere else.
- Being away is still decided by the devices. A calendar entry does not prove the person was there.

**Decide first.** Whether a calendar feed belongs in Kavri at all, and in which phase. The spec changes before any code.

**Done when**, if it is accepted, a gap that matches a meeting can be filled in one click, and with the feed off nothing about the calendar is stored.

## 8. Rates and billable time

**Problem.** Clients, projects, and reports exist, but nothing says what time is worth.

**Where the spec stands.** Invoices, expenses, and estimates are not planned. Billable rates are left out of v1 and "could return as a freelance pack".

**If it is ever wanted, the smallest useful piece.** An hourly rate on a project, a billable switch on a work type, and an amount column in Reports and the export. No invoices.

**Decide first.** Whether Kavri is for client work at all. Until then this stays out.

## What this does to the trial

- Items 1 to 3 do not change how time is recorded, or what counts as needing a correction.
- Everything else waits for the result.
