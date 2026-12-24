# Kavri

Self-hosted time tracker, built for dev work first. Personal project; Zach is the main user, developer, and tester.

Read `docs/spec.md` before planning a feature. It holds the scope, roles, security rules, decisions, and roadmap.

## Commands

- `npm install`, then `npm run check` (build, types, tests). Run it before calling work done.
- `docker compose up --build --detach` runs the server in the background, with its data in the `kavri_data` volume. Zach's real time is on a hosted server that runs the released image, not in this copy. Never run `down --volumes` on either, and use another project name (`-p`) and `KAVRI_PORT` for tests.
- Publishing a GitHub release tagged like `v0.1.0` builds the image on ghcr.io (`release.yml`). `deploy/compose.yaml` runs it behind Traefik; keep it in step with `compose.yaml`.
- Add devices in the web app. `docker compose run --rm kavri device add <name>` does the same (`--for <email>` if there are several people), and `user add`, `user list`, and `user link <email>` manage people.
- `npm run server -- device add <name>` works the same way without Docker. `npm run server` starts the server. These use the separate `data` folder.
- `npm run dev -w @kavri/web` runs the page with live reload, using the server on port 4170.
- `npm run package -w @kavri/cli` makes a standalone `apps/cli/dist/kavri` with Bun, fetched by `npx`.
- `npm run package -w kavri-vscode` makes the installable `apps/vscode/dist/kavri.vsix`. Each package gets its own version from the time. With the same version, VS Code writes over the files of the running copy, and its pages stop working until a reload.
- `npm run test:browser` opens the pages in Chromium (`e2e/`), each test on its own server in memory. The first time, run `npx playwright install chromium --only-shell`. Run it after changing a page.
- Tests import the built packages, so run `npm run build` after changing `packages/`.

## Layout

- `packages/core`: event types, session rules, day splitting, git remote cleanup, upload queue rules, timers, being away, drafts left to review
- `packages/client`: disk queue and server calls for clients that run on Node
- `apps/server`: Fastify API with Node's built-in SQLite. `accounts.ts` has sign-in, devices, and people; `access.ts` has passwords and permissions; `two-factor.ts` has authenticator codes; `backup.ts` has backup and restore, `seal.ts` their encryption, and `daily.ts` the daily run; `drafts.ts` works out what is not an entry yet and accepts what needs no review; `retention.ts` and `data-routes.ts` delete for good; `repos.ts` notices one repo under several names; `work.ts` and `work-routes.ts` have clients, projects, tasks, plans, time off, and review
- `apps/vscode`: extension that records activity or runs timers, with a sidebar, status bar menu, and device settings. `recorder.ts`, `tracker.ts`, `commits.ts`, and `view.ts` hold its rules and use no VS Code API; `src/webview` runs in the pages
- `apps/web`: React and Vite pages, one file for each, served by the server from `apps/web/dist`. `day.ts`, `week.ts`, `report.ts`, `import.ts`, `work.ts`, and `look.ts` hold its rules and use no browser API
- `apps/cli`: `connect`, `start`, `stop`, `status`, `note`, `tasks`, each with `--json`

## Status

We are in the prototype phase. Its goal is to prove that automatic sessions are accurate enough to trust.

The prototype is built: shared core, server, VS Code extension, timesheet page (calendar, week, and day, with a timer and time added by hand), CLI.

Next is two weeks of real use, checked against the list in the spec. Fix what gets in the way of the trial, and do not change how time is recorded unless the trial needs it. Zach chose to build the web app plan in the spec before the trial, so every page is real. Project members and more roles are not built. Do not start other v1 features until the trial passes.

## Rules

- TypeScript everywhere. `packages/core` must not use Node, browser, or VS Code APIs.
- Never collect code. File paths, window titles, and full URLs are off by default.
- Never log tokens. Store only their hashes.
- Person time and agent time are separate. Never add them together.
- Clean git remotes with `normalizeGitRemote` before sending them, since they can contain credentials.
- Times are UTC milliseconds plus an IANA time zone.
- Uploads must be safe to retry: event IDs are unique per device.
- Database migrations are append-only. Never edit one that has shipped.
- In VS Code, the person is working when the window has focus and the computer had input since (`idle-clock.ts`). Where the computer does not tell, `window.state` has to do. Do not use document or editor changes, since agents cause those too.
- `idle-clock.ts` reads one number, the time since the last input. Never learn which key, app, or window it was.
- `away` and `back` marks say when a device saw its person leave and return. They are only sent near recorded work, and only to a server that gives `awayMinutes`. Any sign of the person on another device ends an away, and silence under 2 minutes is never a break.
- A change to when time counts needs its case in `apps/vscode/test/cases.test.ts` and in the spec's table.
- Review decisions are entries that cover a time range. Drafts are whatever recorded time no entry covers. `acceptRecorded` turns them into `automatic` entries once they are over, unless their project needs review; only those that need it are "to accept" (`isWaiting`). Never link a decision to a session ID, since a late upload can change it.
- Timer starts, stops, and notes are stored as marks that are only ever added. Timers are worked out from them, so late or retried uploads stay correct.
- `edit`, `remove`, and `restore` marks change a note or commit, named by `target`. The last to arrive counts, not the latest by its own clock. Anything that deletes a note for good must delete the marks that name it too, since an edit holds its words.
- `isLong` only points at recorded time. It never changes whether time counts, and long time is still accepted by itself.
- A timer takes the place of recorded activity at the same time.
- A `pause` mark ends a recorded session and does nothing to timers. Send one whenever recording is turned off on purpose, or the server joins the session across any break under the person's idle time.
- Idle time and the away limit belong to a person and are kept as a history in `idle_times` and `away_limits`. Never apply a new one to earlier time, or weeks already accepted get new drafts.
- A `commit` mark is only shown beside time. Never turn commits into time or activity, since agents make them too, and never send more than the first line of the message.
- Importing never changes an entry that is there. Entry IDs come from the line in the file, so a file can be imported again.
- Device settings are `machine` scoped, so a repo cannot change them. Windows share what they must agree on through `state.json`.
- An `automatic` entry is still recorded time: it gives way to anything a person saves, never to an import, and `#cutOut` keeps the rest of it. Whatever an edit cuts off is saved as deleted, or it would be accepted again.
- Anything recorded that arrives late goes through `reopenAround`, which takes `automatic` entries near it back so they are worked out again. Retention clears `automatic`, since that time can no longer be worked out.
- Time entered by hand replaces recorded time, but never another entry a person decided on. It counts as a correction, so the trial numbers never look better than they are.
- The served page allows no inline styles or scripts in HTML. Set styles through React.
- Colors come from `styleOf` in `look.ts`, which keeps text readable on any chosen color. Use the CSS variables, never a fixed brand color.
- Keep `cssTarget` in `apps/web/vite.config.js`. Without it the build makes `light-dark()` follow the system and ignore the chosen theme.
- Totals never count deleted time. Reports show accepted time and time to review side by side.
- Two entries for the same person, or the same agent, never overlap.
- Only `retention.ts` deletes recorded activity. It must never change time outside its range: refuse when something reaches across an edge, and put back the ends of timers and sessions that relied on what went. Old activity goes only once nothing in that stretch is left to accept, and never on a day the backup failed.
- A right password without a needed code is `code_needed`. Any new way to sign in or set a password must call `checkCode`.
- Refuse unknown API fields rather than dropping them.
- Every endpoint needs a `summary` and a group in `API_GROUPS` (`app.ts`), so `/docs` stays complete.
- Every read and change of time takes a person, from `request.caller`. Never read `events`, `marks`, or `entries` without one, and test new endpoints with two people. `null` means data from before the first account.
- Owners cannot see other people's time, except accepted entries that person submitted for review on a project with `needsReview`. `VISIBLE` in `work.ts` is the only place that decides this.
- The web app signs in with a cookie. Devices use tokens, which cannot reach accounts, devices, people, or the catalog. The one thing they read about work is `GET /v1/timer-tasks`.
- A start whose task is gone is saved without the task. Never refuse recorded time over a link.
- Backups hold everyone's time. The server makes them each day and the command line at any time, but the web app only shows whether they work. Never let it read or download one. `backup.ts` must not open the database through `Store`, which upgrades it.
- Zach hosts Kavri behind Traefik. Do not rely on fixed addresses or a direct connection.
- Check permissions with `permissionsOf`, not role names.
- Records link the way "How everything connects" in the spec says, in the database and on screen. Change the spec first if a link has to change.
- Review is a setting on a project, off by default, and never on tasks. Time that no project asks to review never needs an OK. Call it review, not approval, and call drafts "to accept".
- Submitted time is locked. Any new way to change an entry or its project must check `isLocked` or `lockedOn`.
- A task sets the project of its time. Save links through `work.settle`, so they cannot disagree. Changing a link is not a correction.
- Pages get what they share from `useShared`, load with `useLoad`, and save with `useChange`.
- One repo under several names is only ever suggested, never combined, since forks share a first commit. `repos.ts` shows a person names from their own devices only. The ID travels in `PUT /v1/repos`, never on recorded time.
- Kavri was called Tymora until December 2026. The old name stays only where it finds data from then: `useOldName`, `OLD_COOKIE`, `OLD_LOOK_KEY`, `old-name.ts`, and `scripts/move-from-tymora.sh`.

## Known gaps

- A device token can read and change all of its own person's time, not only add to it.
- Two-factor is optional, and an owner cannot require it of others. Passkeys are not built. The keys for authenticator codes are readable in the database, since the server needs them.
- Tries at a password are counted in memory, per account. Someone who can reach the server can lock an account's sign-in for 15 minutes.
- Everyone signed in sees the names of all clients, projects, tasks, and people. Project members would limit that.
- The CLI keeps its token in a file only the user can read. v1 should use the OS keychain.
- A note or commit deleted on the timesheet is only hidden, like deleted time. "Delete for good" on its time, or on its days, removes it.
- Commits are noticed only while VS Code is open. A commit whose message was changed takes the earlier one's place by its author time, so both show if they reached the server together, or if the author time was reset.
- The server reads every timer mark to work out timers. Fine for years of one person's use, not for many people.
- Backups are encrypted only when `KAVRI_BACKUP_PASSWORD` is set, and nothing copies them to another computer.
- Deleting for good does not reach older backups, or the copies kept before an update or a restore. A device that was offline can still upload activity from days that were deleted.
- No HTTPS in the server. Use Traefik (see the README), a VPN, or another reverse proxy before changing `KAVRI_HOST` or the port binding in `compose.yaml`.
- `GET /v1/sessions` reads one day either side of the range, so unbroken activity longer than a day would be cut.
- Breaks shorter than the away limit count as work. Calls and reading without touching anything look like being away.
- Reading the last input is untried on real Windows and Linux desktops, and most Wayland desktops other than GNOME do not tell. There, and in remote windows, breaks shorter than the idle time count, and VS Code keeps a window "active" for as long as a task shows progress, so time can run on for hours with nobody there.
- In remote VS Code windows the extension runs on the remote machine, which must be able to reach the server.
- `@vscode/vsce` (packaging only) asks for a `minimatch` with a moderate advisory, so `overrides` in `package.json` gives it a newer one. Drop that once `vsce` asks for it itself. Never run `npm audit fix --force`: it goes back to `vsce` 3.9.1, which has high advisories.
