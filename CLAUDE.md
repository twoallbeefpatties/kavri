# Tymora

Self-hosted time tracker, built for dev work first. Personal project; Zach is the main user, developer, and tester.

Read `docs/spec.md` before planning a feature. It holds the scope, roles, security rules, decisions, and roadmap.

## Commands

- `npm install`, then `npm run check` (build, types, tests). Run it before calling work done.
- `docker compose up --build --detach` runs the server in the background, with its data in the `tymora_data` volume. This is the live copy. Never run `down --volumes` on it, and use another project name (`-p`) and `TYMORA_PORT` for tests.
- `docker compose run --rm tymora device add <name>` creates a device token for it.
- `npm run server -- device add <name>` creates a device token. `npm run server` starts the server. These use the separate `data` folder.
- `npm run dev -w @tymora/web` runs the page with live reload, using the server on port 4170.
- `npm run package -w @tymora/cli` makes a standalone `apps/cli/dist/tymora` with Bun, fetched by `npx`.
- `npm run package -w tymora-vscode` makes the installable `apps/vscode/dist/tymora.vsix`.
- Tests import the built packages, so run `npm run build` after changing `packages/`.

## Layout

- `packages/core`: event types, session rules, day splitting, git remote cleanup, upload queue rules, timers, drafts left to review
- `packages/client`: disk queue and server calls for clients that run on Node
- `apps/server`: Fastify API with Node's built-in SQLite
- `apps/vscode`: extension that records activity or runs timers, with a sidebar, status bar menu, and device settings. `tracker.ts` and `view.ts` hold its rules and use no VS Code API; `src/webview` runs in the pages
- `apps/web`: React and Vite timesheet page, served by the server from `apps/web/dist`. `day.ts` and `week.ts` hold its rules and use no browser API
- `apps/cli`: `connect`, `start`, `stop`, `status`, `note`, each with `--json`

## Status

We are in the prototype phase. Its goal is to prove that automatic sessions are accurate enough to trust.

The prototype is built: shared core, server, VS Code extension, timesheet page (calendar, week, and day, with a timer and time added by hand), CLI.

Next is two weeks of real use, checked against the list in the spec. Fix what gets in the way of the trial, and do not start v1 features until it passes. Reports and projects are drawn in a mockup and wait for that.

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
- Review decisions are entries that cover a time range. Drafts are whatever recorded time no entry covers. Never link a decision to a session ID, since a late upload can change it.
- Timer starts, stops, and notes are stored as marks that are only ever added. Timers are worked out from them, so late or retried uploads stay correct.
- A timer takes the place of recorded activity at the same time.
- A `pause` mark ends a recorded session and does nothing to timers. Send one whenever recording is turned off on purpose, or the server joins the session across any break under 15 minutes.
- Device settings are `machine` scoped, so a repo cannot change them. Windows share what they must agree on through `state.json`.
- Time entered by hand replaces recorded time, but never another accepted entry. It counts as a correction, so the trial numbers never look better than they are.
- The served page allows no inline styles or scripts in HTML. Set styles through React.
- Two entries for the same person, or the same agent, never overlap.
- Refuse unknown API fields rather than dropping them.

## Known gaps

- Any active device token can read all sessions. Fine for one person, not for v1.
- The web app keeps its device token in the browser's local storage. v1 needs real sign-in.
- The CLI keeps its token in a file only the user can read. v1 should use the OS keychain.
- There is no split button. Shortening time in Edit puts the rest back in review, which does the same in two steps. Notes cannot be edited or deleted.
- The server reads every timer mark to work out timers. Fine for years of one person's use, not for many people.
- No HTTPS in the server. Use a VPN or a reverse proxy before changing `TYMORA_HOST` or the port binding in `compose.yaml`.
- `GET /v1/sessions` reads one day either side of the range, so unbroken activity longer than a day would be cut.
- VS Code keeps a window "active" for up to about 100 seconds after the last input, and longer during progress notifications, so sessions can end late. Check this in the two-week trial.
- In remote VS Code windows the extension runs on the remote machine, which must be able to reach the server.
- `@vscode/vsce` (packaging only) has a moderate `minimatch` advisory. The older 3.9.1 has high ones, so do not downgrade.
- No `LICENSE` file yet. The decision is AGPL; add it before publishing.
- The name overlaps with Tymora.io, a business tool with time tracking. Choose the public name before publishing.
