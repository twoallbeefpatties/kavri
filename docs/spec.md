# Kavri spec

Dec 23, 2026 · @Zach

## Summary

Kavri is a self-hosted time tracker that any device can connect to, built for developers first. It captures coding work automatically and counts it, so people neither manage timers nor confirm their own time. Only a project that needs review asks for more.

The core stays general, so freelance, study, or other uses can be added later as packs. Zach is the primary user, developer, and tester; it is a personal tool first. If it works well, his team at work may be the next group to use it.

Building something that can grow over time is part of the goal. Existing trackers such as solidtime, Kimai, and Hackatime are sources of ideas, not replacements.

**Success for v1:** 30 days of tracking real dev work without going back to another tool.

## Goals and non-goals

**Goals**

- Never break a builder’s flow to track time
- Keep every device in sync through one self-hosted server
- Keep working offline without losing time
- Give scripts and AI agents the same API the apps use
- Keep the user in control of what is recorded, shared, and deleted

**Not planned**

- Project management beyond one simple task board: no sprints, dependencies, or custom workflows
- Payroll and shift scheduling
- Expenses, invoices, and estimates
- Screenshots or any other employee monitoring

Rates are the one part of client work that is built: an hourly rate on a project, and what time is worth in Reports. Invoicing could return as a freelance pack.

## Prototype

The riskiest assumption is that automatically captured sessions are accurate enough to trust. A throwaway prototype tests that before the real build starts.

**Build only this**

- VS Code extension that records sessions with repo and branch
- Small single-user server
- Daily review screen: accept, merge, relabel, delete
- CLI with `start`, `stop`, `status`, `note`, and `--json` output

**Check in daily use**

Zach dropped the two-week trial on Dec 24, 2026, so nothing waits for these any more. They have not been checked, and are still how to tell whether capture is good enough.

- [ ] Daily review usually takes under a minute
- [ ] Most sessions need no correction
- [ ] No recorded time was lost
- [ ] It was still in use on the last day

If sessions need constant fixing, change the capture approach before adding to it.

## v1 requirements

v1 is the server, web app, VS Code extension, and CLI, on Windows, macOS, and Linux.

| Area | v1 must |
| --- | --- |
| Capture | Build sessions from VS Code activity and close them after an adjustable idle time |
| Git context | Attach repo, branch, and commits, and map repos to projects with rules set once |
| Parallel work | Count only the focused window as the user’s time |
| Daily review | Accept, merge, split, relabel, delete, reclaim idle gaps, and undo |
| Manual tracking | Start and stop a timer, or enter time by hand, from the web app, VS Code, or CLI |
| Reports | Show time by day, project, repo, and branch, plus a weekly summary |
| Data ownership | Full export, CSV import, real deletion, and a retention setting for raw activity |
| Deployment | Docker Compose, with backup, restore, and safe database migrations |
| CI/CD | GitHub Actions for tests, dependency scans, container images, and signed releases |
| First run | Server up, VS Code paired, and first session recorded in under 10 minutes |

## Architecture and sync

The server is the shared source of truth, but each capture client saves locally first. Losing the connection never loses time.

```text
VS Code + CLI    Web app    AI agents    Later clients
      |             |           |              |
      +------ HTTPS and WSS, one key per device +
                        |
              Self-hosted server
                   Public API
          |             |             |
      Live sync        Core         Packs
                        |
                     Database
```

VS Code and CLI · Queue work offline\
Web app · Daily review, reports\
AI agents · CLI or MCP\
Later clients · Desktop, phone\
HTTPS and WSS,\
one key per device\
Self-hosted server\
Public API · Checks permissions on every request and live connection\
Live sync · Sends changes since last sync\
Core · Users, projects, time entries\
Packs · Dev first, others later\
Database · Encrypted disk and backups

**Sync rules**

- Secure WebSockets carry live updates; plain HTTPS requests cover catch-up after a disconnect
- A reconnecting device asks for everything since its last sync, and retries cannot create duplicates
- Timers store start and end times, so a sleeping device cannot break one
- Starting a new timer stops the old one. A stop says which timer it is for, so one that arrives late from an offline device never ends another. One from the web app, or from the CLI for a timer it did not start while offline, ends whichever runs
- Times are stored in UTC with the original time zone, and device clock errors are detected
- The server supports older client versions, and says clearly when an update is required

**Core data model**

| Record | What it holds |
| --- | --- |
| Raw activity | Private signals from a device, deleted after the retention period |
| Time entry | Start, end, project, tags, source, and who did the work: person or agent |
| Entry metadata | Pack-specific details such as repo and branch, kept out of the core fields |
| Project | Name, owner, visibility, and archive state |
| Share | One project, shared with one person or group, at one access level |
| Device | Owner, public key, last sync, and revoked state |
| Audit event | Who changed what and when, on the web app or the command line, with what was there before |

## When time counts

**Status: built.** "Before" is what the first recorder did in each case, and "Now" is what it does since. `apps/vscode/test/cases.test.ts` runs each case and allows 2 minutes for each break.

Time counts while the person is using the computer for work that VS Code can see. When it cannot tell, it leaves the time out and shows a gap that one click can add, because time that was never worked is harder to notice than a gap.

**Two limits instead of one**

| Limit | Applies when | Default |
| --- | --- | --- |
| Away | Nobody has touched the keyboard, mouse, or trackpad, in any app | 5 minutes |
| Idle time | The person is at the computer, but in another app | 15 minutes |

A break longer than the away limit ends the session at the last input, not when the limit runs out. A shorter one stays in.

**How it knows:** once a minute, the extension asks the operating system how long ago the last input was. That is one number. It never learns which app, key, or window.

| Case | Really worked | Before | Now |
| --- | --- | --- | --- |
| 10 minute coffee, window left open | 60 min | 70 | 60 |
| Four 10 minute breaks in 5 hours | 260 | 300 | 260 |
| 45 minute lunch, window left open | 60 | 60 | 60 |
| The same lunch while a task shows progress | 60 | 105 | 60 |
| Gone for the night, a task shows progress for 3 hours | 30 | 207 | 30 |
| 20 minutes of scrolling and reading in VS Code | 80 | 60 | 80 |
| 10 minutes in a browser that is not recorded, then back | 70 | 70 | 70 |
| 20 minutes in a browser that is not recorded, then back | 80 | 59 | 60, and a gap marked "at the computer" |
| Lid closed for 10 minutes | 60 | 70 | 60 |
| Lid closed for 45 minutes | 60 | 58 | 60 |
| Two windows, or two computers at once | 60 | 60 | 60 |
| Moving to another computer, then 10 minutes in a browser there | 71 | 71, or 61 if that began within 2 minutes | 71 |
| Clock 10 minutes ahead | 60 | 0, set aside | 0, with a warning |
| Clock 10 minutes behind | 60 | 60, at the wrong time | The same, with a warning |

**Rules for each case**

- **A task or agent runs while the person is away:** VS Code calls a window active for as long as a task shows progress, if it started while the person was there. So activity also needs recent input
- **Reading:** scrolling and moving the mouse count while VS Code is in front. VS Code itself only notices clicks and keys
- **Reading or thinking without touching anything:** counts up to the away limit, then becomes a gap
- **Calls and whiteboards:** look the same as being away. Use a timer, or fill the gap. VS Code's sidebar asks about the latest gap of 10 minutes to 4 hours: more of the same work, a call, something else, or nothing. It never asks in a popup, or about a gap made on purpose, and nothing counts until the person says so. The answer is saved as a timer that is over, so a device still only adds
- **Another app:** joined on return if shorter than the idle time. A longer gap says whether the person was at the computer or away, for up to 2 hours after the last recorded work
- **Sleep, a closed lid, or a locked screen:** the same away limit, counted from the last input. A computer that wakes by itself does not count as someone there
- **Several windows or computers:** a computer left alone must not end a session that goes on elsewhere. Silence under 2 minutes is never a break, whatever one device says. Activity on another device ends being away at once
- **VS Code closes or crashes:** at most the last minute is lost. Nothing watched in the meantime, so the idle time decides whether the session goes on, and the gap says that VS Code was closed
- **Recording turned off:** pausing, switching to timers only, or opening a skipped repo ends the session at that moment, and the gap says which it was. A row that starts right after says so too. The reason only explains: it never changes what counts
- **A pause:** lasts until the person resumes, or for 30 or 60 minutes if they chose that. After 30 minutes of work in one that has no end, VS Code points it out once. It never resumes such a pause by itself
- **Browser:** the same limits, for the sites a person chose. See Recording in a browser
- **Offline:** signals and breaks wait on disk with their own times, and give the same result whenever they arrive
- **Wrong clock:** the device compares its clock with the server's and warns when they are over 2 minutes apart. The timesheet lists what was set aside, by device. Times are never shifted silently
- **Travel and clock changes:** already safe, since times are UTC with a time zone
- **A forgotten timer:** the last input decides when to ask, or to stop it, so time in other apps counts. It waits for the idle time
- **The operating system cannot say:** remote windows run the extension on another computer, and some Linux desktops do not tell. There only the idle time counts, and the sidebar says that breaks are less exact

The server has to be updated before the extension, since an older one refuses a mark it does not know. The extension keeps breaks to itself until the server says that it understands them. Earlier days do not change.

**Recording in a browser**

**Status: built, for Chrome and other browsers made from it, and for Firefox.** It is for reviews and research on the web, which VS Code cannot see. It asks more of a person's trust than anything else here, so it does as little as it can.

- It records nothing until the person adds a site. The browser itself asks to allow each one, and does not tell the extension the address of any other page. The one exception is a click on its button, which shows it that one page so it can suggest the site
- A site can be narrowed to one owner or repo, such as `github.com/acme`
- What it records is a label: the repo, named as VS Code names it so that both join one project, or only the site's name. Never the rest of the address, the title, or anything on the page. Pages of GitHub, Codeberg, and Bitbucket that are known not to be in a repo are left out
- It never records private windows, and it puts no script in any page
- A page counts while it is in front and the person used the computer in the last 2 minutes. The browser is asked how long ago that was, which is one number for the whole computer
- It keeps its records until the server has them, reports breaks as VS Code does, and has its own pause. The button shows when it records and when it stopped working
- An answer about a gap waits in the browser for 10 seconds, encrypted, so it can be undone. After that it is sent, and a device still only adds
- It never offers to record the Kavri server itself
- Adding a site changes time from then on only

**When a device goes quiet**

Someone finds out late that recording stopped, since a day without time looks like a day off. So the timesheet says when a device that recorded on most days has sent nothing for 2 whole weekdays. Only the person whose device it is sees that, never an Owner or Admin.

**Still to check:** macOS answers in about 20 milliseconds. Windows and Linux have not been tried on a real desktop. In daily use, note a few breaks and compare: the goal is within 2 minutes for each break, and 5 minutes for a day.

## Technology stack

Everything is written in TypeScript, in one repo, so all clients share the same sync and session logic. VS Code and browser extensions need JavaScript anyway, so any other main language would mean maintaining two.

| Piece | Built with | Phase |
| --- | --- | --- |
| Shared core: types, sync, offline queue, session rules | Plain TypeScript package | Prototype |
| Server | Node and Fastify | Prototype |
| Database | SQLite in the prototype, Postgres from v1 | Prototype |
| Web app | React and Vite, installable on phones from v1 | Prototype |
| VS Code extension | TypeScript and the shared core | Prototype |
| CLI | TypeScript, compiled to standalone executables with Bun | Prototype |
| Browser extension | TypeScript and the shared core | Built |
| Desktop app | The web app inside Tauri 2 | Phase 3 |
| Phones | The same web app, added to the home screen. Small touch screens get a simple timer screen first, with the full site one tap away | Basics in v1, polish in phase 2 |

**Rules**

- The shared core contains no Node, browser, or VS Code code, so it runs anywhere
- Clients use types generated from the server’s OpenAPI description
- Other languages are limited to small native pieces: Rust in the Tauri desktop shell

**Repo layout**

```text
apps/
  server/
  web/
  vscode/
  browser/
  cli/
packages/
  core/        shared types, sync, and session rules
  api-client/  generated from OpenAPI
```

## Roles, projects, and sharing

Four roles cover the full design. Owner, Admin, and User are built. Reporting switches on in phase 2, when sharing arrives.

| Role | Scope | Can do |
| --- | --- | --- |
| Owner | Whole server | Everything, including backups, security settings, and appointing Admins |
| Admin | One workspace | Manage people, devices, and shared projects; edits to others’ time are logged |
| User | One workspace | Track time, create and own projects, and share them |
| Reporting | One workspace | Read reports for assigned projects only |

The code checks individual permissions rather than role names, so a role can change without rewriting access checks. There is always at least one Owner, with a recovery command on the server.

**Projects**

- The creator owns the project, and it is private by default
- Owners can rename, archive, share, or transfer it
- Each share has one level: **View** (see time and reports), **Track** (also log time), or **Manage** (also edit and share)
- Teams come later as another kind of share recipient, with no change to the data model

**Built so far**

- An Admin manages users, clients, projects, rates, and plans, and reviews time, for the whole server, since there are no workspaces yet
- Only an Owner can make someone an Admin or Owner, or change the account of one. Otherwise an Admin could reset an Owner's password and take over the server
- Backups and server settings are for Owners only
- Owners and Admins can read, filter, and export an audit log: changes to people, clients, projects, rates, work types, tasks, plans, reviews, and server settings, and sign-ins, failed tries, security settings, and devices. Rows are only ever added, and a change and its row are saved together or not at all
- The audit log never holds tracked time, what someone does to their own time, emails, links, codes, tokens, or network addresses. Moving a task between columns is not in it. My profile says what Owners and Admins see there
- Owners and Admins see the names of someone's devices, but not when they connected, since that would tell when the person works
- Someone who never joined can be deleted. Anyone else's account is turned off, which keeps their time. Once it is off, an Owner can delete the person and everything of theirs for good, reviewed time included, after typing their name. Their tasks stay without a person, and the audit log keeps their name. The Owner is not told how much time goes, since that is the person's own
- Owners and Admins decide who sees a project: everyone on the server, which is the default, or only its members
- Someone who is not a member does not see its name, tasks, or client, nor people they share no project with. Owners and Admins are always visible, and see every project
- To them, a hidden project does not exist: asking for it answers "not found", and time they record in its repos does not join it
- Tasks and plans go only to people who can see the project
- Someone who is taken off still sees what their own time was for

**Privacy between users**

- Raw activity is visible in the app only to the person who recorded it
- An Admin sees every project. Once people own private projects, an Admin will see only that one exists, its owner, and its storage use
- An Owner or Admin can reset a User's password, and so could sign in as them. The User is signed out and it is noted, but it cannot be prevented
- The server Owner can technically read the database, and the user docs must say so

## Security and privacy

All traffic uses HTTPS and secure WebSockets over TLS 1.3, and every device has its own revocable credential. MQTT is not used: it adds a broker without adding security. mTLS is a later, optional hardening mode.

- **Device keys:** each device creates a key pair when it is paired and signs its requests, so a stolen token is useless alone
- **Device tokens, as built:** a token adds activity, timers, and notes. It cannot change or delete time, notes, or commits, and it reads its person's time only from the last two days, for the sidebar and the CLI
- **Connecting an app:** VS Code, the browser extension, and the CLI ask the server for a code and open the server's own page. The person signs in there with whatever their account asks for, compares the code, and allows or refuses the app, which only then gets its token, once. The app never sees a password, and a request ends after 10 minutes. Only a signed-in person can look up a code, and wrong ones are limited
- **Links that open VS Code:** they hold only the server's address, never a code or token. Any page can open one, so VS Code names the address and asks first, or a stranger's page could have someone's time sent elsewhere
- **Encryption on the way:** apps refuse to sign in to anything but HTTPS or this same computer
- **Tokens:** short-lived, limited in scope, and kept in the OS keychain where available. Built for the CLI with the system's own programs: the keychain on Linux and macOS, and encryption for the Windows account. VS Code uses its encrypted storage, and the browser extension encrypts with a key the browser never gives out. A plain file is only used when asked for with `--no-keychain`
- **Revocation:** takes effect immediately and closes open live connections
- **Access checks:** every query is limited to the user and workspace, with automated tests that try to read another user’s data
- **Sign-in:** passkeys or two-factor sign-in, and no default passwords. Built: passkeys, and a password, plus codes from an authenticator app that each person can turn on, which changing the password then takes too, and that an owner can require of everyone. Someone without it then has to set it up before anything else opens. Devices keep recording
- **Passkeys:** optional, and beside the password, not in place of it. A passkey needs no code, since the device checks its owner first by fingerprint, face, or screen lock, so it is two proofs in one. Adding one takes the password and a code. It works only at the web address it was made at, and only over HTTPS. Setting a new password from a link removes them all, since that is how a taken account is won back. Requiring two-factor sign-in still means codes, since the password goes on working
- **Data collected:** never code; file paths, window titles, and full URLs are off by default
- **Backups:** each daily backup can be copied to a second folder, which the host connects from another disk or computer. Kavri holds no sign-in for it, and never makes the folder, since a missing one means the disk is not there. A failed copy counts as a failed backup, so nothing old is deleted that day
- **Restore test:** `check-backup` restores the newest backup, and its copy, into a temporary place, and says what they hold
- **Storage:** encrypted backups, documented disk encryption, and no sensitive data in logs
- **Secrets in the database:** authenticator keys, GitHub tokens, and calendar addresses are encrypted with `KAVRI_SECRET_KEY`, or with a key the server makes next to the database. Time, names, and emails are not, since reports and search need them: that is what disk encryption is for. A lost key is never replaced by itself, which would turn off two-factor for everyone without a word
- **Waiting records on devices:** VS Code and the CLI encrypt them for a public key, so one can be saved while the keychain is locked. The browser extension encrypts them, and its list of sites, with its own key
- **Browser-facing headers:** every response sets a strict content security policy (own origin only, no framing, no inline scripts or styles), `nosniff`, `no-referrer`, a locked-down permissions policy, and `same-origin` opener policy. Once a browser arrives over HTTPS it is sent HSTS for that host, so it never falls back to plain HTTP. They are set in one place, the server's `onSend` hook
- **Reminders, as built:** a timer that ran 5 hours, or 2, 3, or 8 if the person chose that, and a device that stopped recording, each once. The open page shows them, so no push service is involved, and they are off until a person turns them on in a browser. They follow the rule below too
- **Push notifications:** never include project names or notes, since they pass through outside push services and show on lock screens
- **Updates:** clients and server are released together with one version. The server tells its version only to a valid token, and the client compares. The server asks GitHub for a newer release only if an owner turned that on, once a day, and says nothing about itself
- **Releases:** signed, with dependency scanning in CI

The server can read the data it stores. End-to-end encryption is out of scope for v1 because it would move reports and search onto each device.

## API and AI agent support

Agents use the same public API and permission checks as every other client. The app works fully with all AI features off.

**API (v1)**

- OpenAPI description generated from the code
- Errors that explain how to fix the request
- Safe retries, and a dry-run option for bulk edits and deletes
- Personal access tokens with scopes such as `entries:write` and `reports:read`

**MCP server (built)**

- `kavri mcp` runs beside the agent and uses the same public API. Tools: `get_time`, `get_timer`, `list_tasks`, `start_timer`, `stop_timer`, `log_time`, and `add_note`
- It takes its token from the environment only, and refuses a person's device token
- Time is given with labels, projects, and tasks by name. No rates, and no one else's time

**GitHub (built)**

- Each person can add a token of their own, which only needs to read. The server asks GitHub with it, and nothing else ever gets it back
- A task can point to an issue or pull request. A branch that GitHub made from an issue, such as `12-title`, suggests the task for it
- Pull requests a person merged show beside their time in the Day view, like commits. They are never time, and are not saved

**Built-in AI (phase 2, off by default)**

- Draft session descriptions, project suggestions, and plain-English report questions
- Runs on a model the user chooses, including a local one
- Shows what data would leave the server before a cloud model is enabled

**Agent time**

Entries record whether a person or an agent did the work, and agent runs link to the person’s session. Reports show the two separately and never add them together as the user’s time.

**Agent safety**

- Each agent has its own token, which ends after a chosen number of days, at most 366, and can be revoked at once
- It reads its person's time from the last 35 days. This is more than a device reads, since questions about last month are what it is for
- It adds timers and notes under its own name, which are agent time. It can use the person's timer only if they allowed that when they made the token
- It cannot record activity, under any name, or change or delete anything
- Notes, commit messages, and page titles are treated as untrusted, since they can carry hidden instructions

## Web app plan

The web app follows Harvest’s layout and feel, with Kavri’s own name, logo, and colors. Mint is the default color. The sidebar is Kavri’s own: the timer under the logo, grouped pages with Settings under Manage, and a button that collapses it to icons. Help that is not needed each time opens from a small button beside a heading or a field, by pointer, keyboard, or tap. Warnings and anything that cannot be undone are always in plain sight. Each person chooses, in their browser, the day a week starts on in the Timesheet and Reports, and whether the Timesheet shows a full week or a work week.

| Stage | Pages | Starts |
| --- | --- | --- |
| 1. Look and reports | New look, light and dark themes, custom colors, a sidebar each person arranges, Settings, Reports | Built |
| 2. Organize | Clients, Projects, Tasks, and rules that match repos to projects | Built |
| 3. Plan | Dashboards, Forecast | Built |
| 4. People | Review | Built |
| | Members of a project | Built |
| 5. Client work | Rates and amounts, finding and changing many entries | Built |
| | The Admin role, and a page to manage each person | Built |
| | Last week in short when a new one starts, and a written summary of any time | Built |
| | The Reporting role, workspaces, and sharing levels | Later |

None of these stages change how time is recorded.

- **Tasks** are pieces of work on a kanban board with four columns: To do, In progress, In review, and Done. Time entries link to them
- **Work types** are kinds of work, such as design or meetings. They are a label on time, separate from tasks
- **Review** is a setting on a project, off by default. Time without a project, or on any other project, never needs anyone's OK
- On a project that needs review, people accept their own time first, then submit a week of it. An Owner or Admin marks it reviewed or sends it back. It cannot change in between, or once reviewed
- Turning review off and on again leaves reviewed time reviewed. Time later in that week can then be added, and the person can submit the week again, which puts all of it up for review. It cannot be taken back then, since that would unlock what was reviewed
- Reviewers see submitted entries on those projects, never other time and never raw activity
- Recorded time is accepted by itself once it is over, unless its project needs review. "Over" means that the idle time has passed and no device has sent more of it for 5 minutes
- On a project that needs review, recorded time is "to accept" until the person accepts it, so it is not mixed up with Review
- Time that was accepted by itself still gives way to time entered by hand, but never to an import. Editing, splitting, or merging it makes it the person's own. Whatever an edit cuts off is deleted, or it would be accepted again
- Time from before the first account waits for that account
- Accounts came before the rest of v1, because the web app is the server's own page and should not connect like a device. People sign in; only capture clients are devices
- **Changing many entries** sets their project, task, work type, repo, or branch together, or deletes them, with one undo. It works in Day, and in Reports from every entry or an opened row. Their times never change. Entries in a submitted week are left out, and the page says how many
- **Gaps** are listed on the Review page, a week at a time, for the person themselves only. They are the ones Day shows, less any time the person deleted and any gap over 4 hours, which is more likely a night. The sidebar has the same limit. One can be put aside as not work. That is kept in the browser, by its start and end, since it says nothing about any time
- **Rates** belong to projects and are kept as a history, so a new one changes only time from its moment on. A work type can be marked as not billable. Only Owners and Admins see rates
- Agent time is worth nothing, and neither is time still to accept. There is one currency for the server, and nothing is converted
- **A calendar** can be read from its secret address, one for each person. A meeting that is over is offered in the Day view and among the gaps in Review, but only where there is no time yet. It never becomes time by itself, since a calendar does not say who was there
- Names of meetings are off by default, like window titles, and are never saved. Only the address is stored, and it is never shown again. Kavri reads calendars over HTTPS from public addresses only, so an address cannot be used to reach the server's own network. Each is worked out in a thread of its own, which is stopped after 5 seconds, so no calendar can hold up the server
- Everyone works on the board. Only Owners and Admins change clients, projects, work types, plans, and people's hours

## How everything connects

Every record has a planned link to the others, both in the database and on screen. Build each stage to this map, and change the map first if a link needs to change.

```text
Client -< Project -< Task
             |         |
             +---------+--< Time entry >-- Person, Work type
             |
             +--< Repo rule, Plan, Submitted week, Member, Rate

Person --< Device, Submitted week, Plan, Member
Person --- Calendar
```

**In the database**

| Record | Links to | Rule | Stage |
| --- | --- | --- | --- |
| Client | Nothing | Archived, not deleted, once it has projects | 2 |
| Project | One client, or none for internal work | Archived, not deleted, once it has time | 2 |
| Rate | One project | What an hour is worth from a moment on | 5 |
| Repo rule | One project | A repo matches one project at most. `owner/repo` typed for a project is saved as `github.com/owner/repo`, the name recorded time has, unless it is already a label | 2 |
| Repo ID | One person, and the name a repo has on their device | The ID of the first commit. Only used to suggest that two names are one repo | 2 |
| Work type | Nothing | One list for the whole server. Each is billable or not | 2 |
| Calendar | One person | Only its address. Meetings are read when a day is opened, and not stored | 5 |
| Task | One project. One person, or nobody yet | Has a short key, such as `BOOK-12`, that never changes or gets reused | 2 |
| Time entry | One person. Optionally one project, one task, and one work type | A task sets the project, so the two can never disagree. The client comes from the project and is not stored twice | 2 |
| Timer start | Optionally one task | The task carries over to the time it records | 2 |
| Plan | One person, one project, one week | Holds planned hours, never real ones. Taken from the hours a person works in a week, it gives what they have free in Forecast | 3 |
| Member | One person, one project | Decides who can see a project and its tasks, once the project is limited to its members | 4 |
| Submitted week | One person, one project, and whoever decided on it | Only on projects that need review. Covers that person's accepted entries there in the week, and locks them until sent back | 4 |

**One repo under several names**

A repo is named after its git remote, or its folder without one. The name changes when a remote is added or renamed, and one person may work locally on what another has from GitHub.

- Devices send the ID of the repo's first commit, apart from recorded time. It is the same in every full copy. A copy without its full history sends nothing
- Names with the same ID are suggested as one repo. A fork has the same ID too, so a person always decides, and can keep them apart for good
- Putting them together means one project with both names. Recorded time keeps the name it had
- Someone sees only names from their own devices, matched with each other and with repos in projects. A folder name from another person is never shown or matched
- A folder name used for several repos is not suggested

**Linking time to tasks**

- An entry has one task at most. Split the time to cover two
- A repo added to a project brings along accepted time that has no project yet
- Drafts are worked out, not stored, so they only ever suggest a task. The link is saved on the entry once the time is accepted, by a person or by itself
- A branch that contains a task's key, such as `book-12-reminders`, suggests that task. Nothing is linked until the time is accepted
- Time can also be linked by starting a timer from a task, or by choosing a task in Add time and Edit
- Moving a card never changes time, and linking time never moves a card
- A task that moves to another project takes its time along. This is refused if any of that time falls in a week submitted for review, on either project
- Deleting a task is only possible while it has no time. After that it can be archived
- Agent time on a task is shown beside person time and never added to it
- A task shows your own time. Other people's time appears only once they submit it for review

**On screen**

| Page | Leads to |
| --- | --- |
| Timesheet | An entry opens its task and project. In Week, a row opens the entries behind it, by day, and a time opens its day. What all of them share is said once, and entries that follow each other and say the same read as one until opened. |
| Clients | A client opens its projects and their time |
| Projects | A project opens its client, repos, tasks, people, planned hours, and time. Repos that are probably the same are suggested here |
| Tasks | A task opens its project, client, person, and linked time |
| Reports | Time grouped by client, project, task, work type, repo, or branch, each opening its own page. Every entry can be found and changed there. A row opens the entries behind it |
| Dashboards | A row opens the entries behind it. A project opens its page. A person opens their time, tasks, and plans |
| Forecast | A person and their projects open |
| Audit log | For Owners and Admins. A person's page opens what was done by or about them |
| Review | A submitted week opens its time by task and day, with the person and project. A row opens the entries behind it |

An entry in Reports, Dashboards, Review, or Week opens its day in the Timesheet, with that entry marked. Only your own does, and your agents'. Going back returns to the same numbers.

Links on screen follow permissions: a name the person may not open is plain text or hidden.

## Roadmap

Zach decides when each phase starts. No dates are set yet.

1. **Prototype:** VS Code capture, small server, daily review, and CLI. Built. The two-week trial was dropped on Dec 24, 2026.
2. **Phase 1, v1:** full server, sync, accounts, device pairing, web app, VS Code extension, CLI, and dev pack. The web app installs on phones for basic use. Done after 30 days of real use.
3. **Phase 2, connect:** phone-friendly web app screens with push reminders, webhooks, optional AI features, and project sharing with a Reporting role. Built already: the browser extension, GitHub links, the MCP server, and the Admin role.
4. **Phase 3, everywhere:** desktop app with idle detection across apps, teams, and a second pack to test that the core is truly general.
5. **Long term, optional:** native iOS and Android apps, only if the web app proves too limited on phones.

A public plugin system waits until two packs exist and show what they share.

**Possible work team pilot**

Until it has proved itself, this is a personal, self-hosted project. The earliest point for a pilot is after phase 2, once sharing and the Admin and Reporting roles exist. Before anyone joins:

- [ ] The employer has approved the tool, its hosting, and who owns the code
- [ ] It runs on a separate, work-approved server, not Zach’s personal one
- [ ] Company single sign-on works, and leavers lose access promptly
- [ ] Client names and regulated data are kept out of notes, repo labels, and AI prompts, or explicitly approved
- [ ] Cloud AI features are off unless approved
- [ ] The team knows what is recorded and who can see it, and joining is voluntary

## Decisions and risks

| Topic | Decision |
| --- | --- |
| License | AGPL, version 3 only, since allowing later versions could not be taken back. Outside contributions need an agreement that still allows other license terms |
| Tasks and estimates | Tasks and their board are in the web app, and a branch name can suggest one. Time estimates are not built |
| Idle timeout | 15 minutes by default, and tuned with prototype data. Each person sets their own for all their devices, and a change counts from then on, so earlier days do not change |
| Commits | Only the first line of a person's own commits, only while recording is on, or a timer runs in manual mode, and it can be turned off on each device. One made while it was off is never sent later. They are never time, and nothing about the changed files is sent |
| Accepting recorded time | By itself, unless the project needs review. Zach decided this on Dec 24, 2026. Nobody may ever look at that time, so glance over your days now and then |
| Two-week trial | Dropped by Zach on Dec 24, 2026, so that what waited for it could be built. Automatic sessions are therefore not yet shown to be accurate enough, only believed to be |
| Device tokens | They add, and read the last two days. A stolen one cannot change or read back earlier time |
| Calendar feed | In, as an offer for gaps only. The desktop app stays in phase 3 |
| Browser extension | In, on Dec 24, 2026, at Zach's request. Only for sites a person adds, and only the repo or the site's name. For Chromium and Firefox. Zach first kept it out of stores until a production release, then decided on Dec 27, 2026 to publish it in the Chrome Web Store and have Mozilla sign it. See `stores.md` |
| Signing in from apps | On the server's own page, not with a pasted token. Passkeys cannot be used inside VS Code or a terminal, and no app should see a password. Zach asked for this on Dec 27, 2026. Tokens to copy are only for scripts and AI agents |
| Agent tokens | A kind of their own, which ends by itself. They read 35 days, and act as the person only if that was allowed |
| Looking for updates | Off by default, since it is the one thing the server would ask an outside service by itself |
| Updating the VS Code extension | On a click, from Kavri's releases on GitHub. The server says which release it is, but never where to get it, or it could put any program on its people's computers |
| Passkeys | Beside the password. Each needs the device to check its owner, so no code is asked for |
| Changing a password | Takes a code too when two-factor is on. Zach decided this on Dec 26, 2026, so that an open browser and a known password are not enough |
| Time that ran long | Recorded time of 5 hours or more without a break says "Long: check this" until the person accepts, edits, or deletes it. It is still accepted by itself, since only a project that needs review asks for that. The 5 hours are a guess, to be set by real use |
| Changing notes and commits | A note can be edited or deleted and a commit deleted, each with undo. The first text stays until it is deleted for good |
| Imported time | Accepted right away, never over an existing entry, and counted as a correction like time added by hand. A line that starts and ends at the same time and says it took the whole day ends the next day |
| Raw activity | Kept until the person chooses a number of days, so nothing is lost by surprise. A default of 30 days is still to be decided. Accepted entries stay until deleted, and activity stays until its time is accepted or deleted |
| Private projects | Admins cannot see inside them, and v1 has no audit option. Any later option applies only to projects created after people are told |
| Name | Kavri |

**Main risks**

| Risk | Response |
| --- | --- |
| Too much scope for one developer | Build the smallest useful piece of each item |
| Reading, debugging, and agent runs look idle | Use a generous timeout and let review reclaim gaps |
| Reviewing becomes a chore | Limit it to one reminder a day and measure review time in the prototype |
| Phones restrict background activity | Use manual timers and push reminders on phones; automatic capture stays on computers |
| App signing and store reviews slow releases | Put off the desktop app until the core is stable, and keep the browser extension on the releases page too, so a slow review holds up nobody; phones use the web app, which needs no store |
