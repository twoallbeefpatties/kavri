# Tymora spec

Dec 23, 2026 · @Zach

## Summary

Tymora is a self-hosted time tracker that any device can connect to, built for developers first. It captures coding work automatically, then asks for a quick daily review instead of making people manage timers.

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

- Project management features such as boards and sprints
- Payroll, shift scheduling, and timesheet approvals
- Screenshots or any other employee monitoring

Clients, billable rates, and invoicing are left out of v1. They could return as a freelance pack.

## Prototype

The riskiest assumption is that automatically captured sessions are accurate enough to trust. A throwaway prototype tests that before the real build starts.

**Build only this**

- VS Code extension that records sessions with repo and branch
- Small single-user server
- Daily review screen: accept, merge, relabel, delete
- CLI with `start`, `stop`, `status`, `note`, and `--json` output

**Use it for two weeks, then check**

- [ ] Daily review usually takes under a minute
- [ ] Most sessions need no correction
- [ ] No recorded time was lost
- [ ] It was still in use on the last day

If sessions need constant fixing, change the capture approach before building anything else.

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
AI agents · CLI first, then MCP\
Later clients · Browser, desktop, phone\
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
- Starting a new timer stops the old one; overlaps found after offline work are flagged for review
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
| Audit event | Who changed what, when, and through which device or token |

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
| Browser extension | TypeScript and the shared core | Phase 2 |
| Desktop app | The web app inside Tauri 2 | Phase 3 |
| Phones | The same web app, added to the home screen | Basics in v1, polish in phase 2 |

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
  cli/
packages/
  core/        shared types, sync, and session rules
  api-client/  generated from OpenAPI
```

## Roles, projects, and sharing

Four roles cover the full design, but v1 only needs Owner and User. Admin and Reporting switch on in phase 2, when sharing arrives.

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

**Privacy between users**

- Raw activity is visible in the app only to the person who recorded it
- For a private project, an Admin sees only that it exists, its owner, and its storage use
- The server Owner can technically read the database, and the user docs must say so

## Security and privacy

All traffic uses HTTPS and secure WebSockets over TLS 1.3, and every device has its own revocable credential. MQTT is not used: it adds a broker without adding security. mTLS is a later, optional hardening mode.

- **Device keys:** each device creates a key pair when it is paired and signs its requests, so a stolen token is useless alone
- **Tokens:** short-lived, limited in scope, and kept in the OS keychain where available
- **Revocation:** takes effect immediately and closes open live connections
- **Access checks:** every query is limited to the user and workspace, with automated tests that try to read another user’s data
- **Sign-in:** passkeys or two-factor sign-in, and no default passwords
- **Data collected:** never code; file paths, window titles, and full URLs are off by default
- **Storage:** encrypted backups, documented disk encryption, and no sensitive data in logs
- **Push notifications:** never include project names or notes, since they pass through outside push services and show on lock screens
- **Releases:** signed, with dependency scanning in CI

The server can read the data it stores. End-to-end encryption is out of scope for v1 because it would move reports and search onto each device.

## API and AI agent support

Agents use the same public API and permission checks as every other client. The app works fully with all AI features off.

**API (v1)**

- OpenAPI description generated from the code
- Errors that explain how to fix the request
- Safe retries, and a dry-run option for bulk edits and deletes
- Personal access tokens with scopes such as `entries:write` and `reports:read`

**MCP server (phase 2)**

- A few task-shaped tools: `start_timer`, `log_time`, `get_summary`, `find_gaps`, `suggest_edits`

**Built-in AI (phase 2, off by default)**

- Draft session descriptions, project suggestions, weekly summaries, and plain-English report questions
- Runs on a model the user chooses, including a local one
- Shows what data would leave the server before a cloud model is enabled

**Agent time**

Entries record whether a person or an agent did the work, and agent runs link to the person’s session. Reports show the two separately and never add them together as the user’s time.

**Agent safety**

- Each agent has its own expiring, revocable token, read-only by default
- Agents suggest changes for daily review; direct writes are opt-in
- Every agent action is logged under the agent’s name
- Notes, commit messages, and page titles are treated as untrusted, since they can carry hidden instructions

## Roadmap

Each phase starts only when the one before it has proved itself in daily use. No dates are set yet.

1. **Prototype:** VS Code capture, small server, daily review, and CLI. Done when the two-week check passes.
2. **Phase 1, v1:** full server, sync, accounts, device pairing, web app, VS Code extension, CLI, and dev pack. The web app installs on phones for basic use. Done after 30 days of real use.
3. **Phase 2, connect:** phone-friendly web app screens with push reminders, browser extension, GitHub issue and PR links, MCP server, webhooks, optional AI features, and project sharing with Admin and Reporting roles.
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
| License | AGPL. Outside contributions need an agreement that still allows other license terms |
| Tasks and estimates | Not in v1. The git branch acts as the task; estimates arrive in phase 2 with GitHub issues |
| Idle timeout | 15 minutes by default, adjustable, and tuned with prototype data |
| Raw activity | Kept 30 days by default, adjustable. The prototype keeps everything. Accepted entries stay until deleted |
| Private projects | Admins cannot see inside them, and v1 has no audit option. Any later option applies only to projects created after people are told |
| Name | Tymora |

**Main risks**

| Risk | Response |
| --- | --- |
| Too much scope for one developer | Hold each phase until the last one is in daily use |
| Reading, debugging, and agent runs look idle | Use a generous timeout and let review reclaim gaps |
| Reviewing becomes a chore | Limit it to one reminder a day and measure review time in the prototype |
| Phones restrict background activity | Use manual timers and push reminders on phones; automatic capture stays on computers |
| App signing and store reviews slow releases | Put off the desktop app and browser extension until the core is stable; phones use the web app, which needs no store |
