# Tymora

Self-hosted time tracker, built for dev work first. Personal project; Zach is the main user, developer, and tester.

Read `docs/spec.md` before planning a feature. It holds the scope, roles, security rules, decisions, and roadmap.

## Commands

- `npm install`, then `npm run check` (build, types, tests). Run it before calling work done.
- `npm run server -- device add <name>` creates a device token. `npm run server` starts the server.
- `npm run package -w tymora-vscode` makes the installable `apps/vscode/dist/tymora.vsix`.
- Tests import the built core, so run `npm run build` after changing `packages/core`.

## Layout

- `packages/core`: event types, session rules, day splitting, git remote cleanup, upload queue rules
- `apps/server`: Fastify API with Node's built-in SQLite
- `apps/vscode`: extension that records activity, queues it on disk, and uploads it

## Status

We are in the prototype phase. Its goal is to prove that automatic sessions are accurate enough to trust.

Done: shared core, server, VS Code extension.

Next, in order:

1. `apps/web`: daily review screen to accept, merge, relabel, and delete. The server needs storage and endpoints for this. Save accepted sessions as their own entries: a session's ID comes from its first event, so a late upload can change it.
2. `apps/cli`: `start`, `stop`, `status`, `note`, each with `--json`. The server needs manual timers for this.

Then two weeks of real use, checked against the list in the spec.

## Rules

- TypeScript everywhere. `packages/core` must not use Node, browser, or VS Code APIs.
- Never collect code. File paths, window titles, and full URLs are off by default.
- Never log tokens. Store only their hashes.
- Person time and agent time are separate. Never add them together.
- Clean git remotes with `normalizeGitRemote` before sending them, since they can contain credentials.
- Times are UTC milliseconds plus an IANA time zone.
- Uploads must be safe to retry: event IDs are unique per device.
- Database migrations are append-only. Never edit one that has shipped.
- In VS Code, only `window.state` (focus and input) counts as the person working. Do not use document or editor changes, since agents cause those too.
- Refuse unknown API fields rather than dropping them.

## Known gaps

- Any active device token can read all sessions. Fine for one person, not for v1.
- No HTTPS in the server. Use a VPN or a reverse proxy before changing `TYMORA_HOST`.
- `GET /v1/sessions` reads one day either side of the range, so unbroken activity longer than a day would be cut.
- VS Code keeps a window "active" for up to about 100 seconds after the last input, and longer during progress notifications, so sessions can end late. Check this in the two-week trial.
- In remote VS Code windows the extension runs on the remote machine, which must be able to reach the server.
- `@vscode/vsce` (packaging only) has a moderate `minimatch` advisory. The older 3.9.1 has high ones, so do not downgrade.
- No `LICENSE` file yet. The decision is AGPL; add it before publishing.
- The name overlaps with Tymora.io, a business tool with time tracking. Choose the public name before publishing.
