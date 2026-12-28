# Kavri

Self-hosted time tracker, built for dev work first. Personal project; Zach is the main user, developer, and tester.

Read `docs/spec.md` before planning a feature. It holds the scope, roles, security rules, decisions, and roadmap.

## Commands

- `npm install`, then `npm run check` (build, types, tests). Run it before calling work done.
- `docker compose up --build --detach` runs the server in the background, with its data in the `kavri_data` volume. Zach's real time is on a hosted server that runs the released image, not in this copy. Never run `down --volumes` on either, and use another project name (`-p`) and `KAVRI_PORT` for tests.
- Publishing a GitHub release tagged like `v0.1.0` builds the image on ghcr.io, then adds both extensions and the `kavri` command to the release (`release.yml`). `deploy/compose.yaml` runs it behind Traefik; keep it in step with `compose.yaml`.
- `docker compose run --rm kavri check-backup` restores the newest backup and its copy into a temporary place, and says whether they work.
- Add devices in the web app. `docker compose run --rm kavri device add <name>` does the same (`--for <email>` if there are several people), and `user add`, `user list`, and `user link <email>` manage people.
- `npm run server -- device add <name>` works the same way without Docker. `npm run server` starts the server. These use the separate `data` folder.
- `npm run dev -w @kavri/web` runs the page with live reload, using the server on port 4170.
- `npm run package -w @kavri/cli` makes a standalone `apps/cli/dist/kavri` with Bun, fetched by `npx`.
- `npm run package -w kavri-vscode` makes the installable `apps/vscode/dist/kavri.vsix`. Outside a release, each package gets its own version from the time. With the same version, VS Code writes over the files of the running copy, and its pages stop working until a reload.
- `node scripts/check-vsix.mjs <file> [tag]` says whether a packaged extension is complete. CI packages one on every push, and the release workflow adds it to the release.
- `npm run build` makes `apps/browser/dist`, which Chromium loads as an unpacked extension, and `dist-firefox`, for `about:debugging` in Firefox. `node scripts/check-browser.mjs <folder> [tag]` says whether one is complete.
- `npm run test:browser` opens the pages in Chromium (`e2e/`), each test on its own server in memory. The first time, run `npx playwright install chromium`; the browser extension needs all of it, and its test is skipped without. Run it after changing a page.
- Tests import the built packages, so run `npm run build` after changing `packages/`.

## Layout

- `packages/core`: `day-view.ts` has today and its last gap for the sidebar and the popup. Also event types, session rules, day splitting, git remote cleanup, upload queue rules, timers, being away, drafts left to review. `tracker.ts` has breaks, pauses, and timers as one device sees them, for VS Code and the browser
- `packages/client`: disk queue, encrypted by `sealed.ts`, and server calls for clients that run on Node
- `apps/server`: Fastify API with Node's built-in SQLite. `accounts.ts` has sign-in, devices, and people; `access.ts` has passwords and permissions; `two-factor.ts` has authenticator codes; `secrets.ts` encrypts what the server must read again; `backup.ts` has backup and restore, `seal.ts` their encryption, and `daily.ts` the daily run; `drafts.ts` works out what is not an entry yet and accepts what needs no review; `retention.ts` and `data-routes.ts` delete for good; `updates.ts` looks for newer releases; `repos.ts` notices one repo under several names; `audit.ts` and `audit-routes.ts` have the audit log and its export; `calendar.ts` reads calendars, and `calendar-worker.ts` works them out in a thread that is stopped when it takes too long; `github.ts` asks GitHub; `passkeys.ts` checks passkeys; `pairing.ts` has the requests of apps that want to be connected; `work.ts` and `work-routes.ts` have clients, projects, tasks, plans, and review
- `apps/vscode`: extension that records activity or runs timers, with a sidebar, status bar menu, and device settings. `recorder.ts`, `commits.ts`, `view.ts`, `link.ts`, and `update.ts` hold its rules and use no VS Code API; `src/webview` runs in the pages
- `apps/browser`: extension for Chromium (`dist`) and Firefox (`dist-firefox`, whose manifest `copy.js` makes) that records chosen sites and runs timers. `vault.ts` encrypts its token. `sites.ts`, `watch.ts`, `last-input.ts`, and `storage.ts` hold its rules and use no browser API; only `worker.ts` changes anything
- `apps/web`: React and Vite pages, one file for each, served by the server from `apps/web/dist`. `bulk-bar.tsx` changes many entries, `connect.tsx` lets a person allow an app, `audit.tsx` is the audit log, with its sentences in `audit-text.ts`, `gaps.tsx` lists the gaps of a week on the Review page, and `server-card.tsx` has the calendar, GitHub, and server settings. `day.ts`, `week.ts`, `report.ts`, `phone.ts`, `reminders.ts`, `switcher.ts`, `import.ts`, `work.ts`, and `look.ts` hold its rules and use no browser API
- `docs/brand`: the logo, drawn once as SVG in `logo/`, and every icon made from it. Never change a PNG, an icon, or an app's copy by hand: change the drawing and run `node scripts/make-brand.mjs` (needs `rsvg-convert`), which writes them all. Its README says which goes where
- `apps/cli`: `connect`, `start`, `stop`, `status`, `note`, `tasks`, each with `--json`, and `mcp` for AI agents (`mcp.ts`, no SDK)

## Status

The prototype is built: shared core, server, VS Code extension, web app, CLI. So is everything in `docs/plan.md`: copied backups, bulk changes, access limits, a calendar feed, rates, managing people, an MCP server, GitHub links, passkeys, and a browser extension.

Zach dropped the two-week trial on Dec 24, 2026. Whether automatic sessions are accurate enough is still unproven, so take reports of wrong time seriously, and do not change how time is recorded without a reason from real use. The Reporting role, workspaces, sharing levels, and invoices are not built.

## Rules

- TypeScript everywhere. `packages/core` must not use Node, browser, or VS Code APIs.
- Someone else has the `@kavri` name on npm. Those packages only ever come from this repo: never install, publish, or update one from there. Dependabot skips them.
- `@types/node` and `@types/vscode` match the oldest versions in `engines`. Raise them only together.
- Never collect code. File paths, window titles, and full URLs are off by default.
- Never log tokens. Store only their hashes.
- Person time and agent time are separate. Never add them together.
- Clean git remotes with `normalizeGitRemote` before sending them, since they can contain credentials.
- Times are UTC milliseconds plus an IANA time zone. The server's routes take the moment from `now()`, never `Date.now()`, so tests can set it.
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
- A stop names its timer by when that started (`started`). `sendMarks` leaves that out for a server too old to know it.
- `PhoneScreen` replaces only the plain timesheet, on small touch screens (`onPhone`). Every other address opens the full page, so links keep working. Keep it to the timer and today.
- A reminder never says what time is for, or which device it is about: it can show on a locked screen.
- The CLI takes its keychain through `Io`, so tests never reach the real one. Records of a token from the environment wait apart from those of a saved connection (`queueFolder`), or they would go up under the wrong account. Never pass a token to a program as an argument. A locked keychain is the problem `locked`, and records still wait on disk.
- A `pause` mark ends a recorded session and does nothing to timers. Send one whenever recording is turned off on purpose, or the server joins the session across any break under the person's idle time.
- Idle time and the away limit belong to a person and are kept as a history in `idle_times` and `away_limits`. Never apply a new one to earlier time, or weeks already accepted get new drafts.
- A pause can say why (`reason`), and a `closed` mark says when VS Code was last seen open. Both only explain a gap: `closed` never ends or changes a session.
- The browser extension sees only sites the person added, through access the browser gives for each. Never ask for access to all sites, add a content script, or send more than the repo or the site's name. `activeTab` is for the popup's suggestion only.
- The version in the repo stays 0.0.1, which means "built from source". `scripts/set-release.mjs` puts a release's version in, and only `release.yml` runs it. Clients compare themselves with the server's `kavri-release` header, never with GitHub.
- The extension updates itself only on a click, from an address it makes with `extensionFile`. Never take a download address or a file from the server.
- Apps connect by signing in on the server's own page (`/v1/auth/requests`, then `#connect=` with the code), never with a form of their own: they must not see passwords, and passkeys do not work there. The token is given once, to whoever holds the secret. Only that secret's hash is kept, in memory, and neither the secret nor a token goes in a link.
- Apps sign in only to HTTPS or this same computer (`readServer`), and keep the token encrypted: never fall back to a plain file or storage by itself.
- A link that opens VS Code holds only the address, and always asks the person with it in view. Any page can open one.
- Whatever the server must read again (authenticator keys, GitHub tokens, calendar addresses) goes through `Secrets` in `store.ts`. A new one goes in the `SECRETS` list there. Never log a key, make a new one when secrets already have one, or lock a backup with a key that only the server has.
- `KAVRI_SECRET_KEY` changes only when the server starts, not from a command beside it. `Store` without a key opens everything but secrets.
- `DiskQueue` never loses a record over encryption: one whose key is not there stays where it is and counts as `locked`. Whatever tells about work in the browser extension's storage goes in `PRIVATE` (`storage.ts`).
- Releases send the browser extension to the Chrome Web Store and have Mozilla sign it, once the variables in `docs/stores.md` are set. A store that fails or is slow never holds up a release. Never change the Firefox ID, or put a store key in a file. A change to what the extension sends or may see needs `docs/privacy.md`, the answers in `docs/stores.md`, and the store's dashboard to change too.
- VS Code's extension is in no store, and the `kavri` command is not signed.
- The question about a gap stays in the sidebar, adds nothing by itself, and goes through `tracker.add`, which keeps 1 ms clear of the timers around it.
- The server asks nobody about updates unless `lookForUpdates` is on. `kavri-vscode-<version>.vsix` has to be the last file added to a release, since servers take it as ready then.
- A merged pull request, like a commit, is only shown beside time. Never store it.
- A `commit` mark is only shown beside time. Never turn commits into time or activity, since agents make them too, and never send more than the first line of the message.
- Importing never changes an entry that is there. Entry IDs come from the line in the file, so a file can be imported again.
- Device settings are `machine` scoped, so a repo cannot change them. The server's address is `application` scoped with `ignoreSync`, and the token is only sent to the address it was made for (`TOKEN_URL_KEY`). Windows share what they must agree on through `state.json`.
- An `automatic` entry is still recorded time: it gives way to anything a person saves, never to an import, and `#cutOut` keeps the rest of it. Whatever an edit cuts off is saved as deleted, or it would be accepted again.
- Anything recorded that arrives late goes through `reopenAround`, which takes `automatic` entries near it back so they are worked out again. Retention clears `automatic`, since that time can no longer be worked out.
- Time entered by hand replaces recorded time, but never another entry a person decided on. It counts as a correction, so the numbers never look better than they are.
- The served page allows no inline styles or scripts in HTML. Set styles through React.
- Security response headers (CSP, HSTS, permissions policy, and the rest) are set in one place, the server's `onSend` hook in `app.ts`. Add or change them only there, so no route can be missed. HSTS never has `includeSubDomains`, since names below Kavri's are not its to decide about. A proxy in front can still replace any of these headers.
- Colors come from `styleOf` in `look.ts`, which keeps text readable on any chosen color. Use the CSS variables, never a fixed brand color.
- The page, cards, and sidebar are neutral. The highlight color is only for what is chosen, running, or still to do, and for charts. Facts about one thing go in `Facts` (`shared.tsx`), and states in a `badge`. Use `Loading` and `Empty` from there too.
- Names of projects and people come from `ProjectLink` and `PersonLink`, whose hover card shows only what the catalog already gives this person. Never put someone's time in one, or anything their page does not say.
- A list says only what differs. What most rows share gets a check, a dash, or one line above them, and only what is left to do gets a `badge` or the highlight color. Buttons repeated on every row look like buttons only on the row in use, but stay in sight for touch. `foldCommits` puts three or more commits in a row behind their number.
- In the calendar, accepted time is filled and time to accept is a dashed outline. Never tell them apart by color alone.
- `--page` lies behind, and `--surface` is what lies on it: cards, tables, fields, menus. `LIGHT_PAGE` and `DARK_PAGE` in `look.ts` must match `--page` when light and `--surface` when dark, since text colors are worked out from them.
- Distances between things and corners come from `--gap-*` and `--round-*` in `style.css`, never a number of their own (`style.test.ts`). In charts, time to accept is striped (`--stripes`), not only lighter.
- Help that a person can do without goes in a `Hint` (`ui.tsx`), beside a heading or label, never as a paragraph on the page. Warnings, state, what is shared or sent, and anything that cannot be undone stay in plain sight.
- Keep `cssTarget` in `apps/web/vite.config.js`. Without it the build makes `light-dark()` follow the system and ignore the chosen theme.
- Totals never count deleted time. Reports show accepted time and time to review side by side.
- Two entries for the same person, or the same agent, never overlap.
- Only `retention.ts` deletes recorded activity, apart from `deletePerson` in `store.ts`, which takes everything of someone whose account is off. A new table with a person's rows goes in its `PERSONAL` list. `retention.ts` must never change time outside its range: refuse when something reaches across an edge, and put back the ends of timers and sessions that relied on what went. Old activity goes only once nothing in that stretch is left to accept, and never on a day the backup failed.
- While two-factor is required, someone without it gets `two_factor_needed` everywhere except routes with `beforeTwoFactor`. Give that only to what setting it up needs.
- A right password without a needed code is `code_needed`. Every way to sign in or set a password calls `checkCode`, also changing it while signed in, and any new one must. A passkey is the one exception, since the device checks its owner first: always require that check. A password set from a link removes all passkeys.
- Passkeys ask for ES256 first (`KINDS` in `passkeys.ts`). Never use the library's own list: it puts ML-DSA first on newer Node, which some password managers save and then cannot use.
- Never call `toJSON` on a passkey, or ask for one while a dialog is open. The extensions of some password managers break on both, after saving a passkey that Kavri then never gets. Log why a passkey was refused, never the challenge or the answer.
- Refuse unknown API fields rather than dropping them.
- Every endpoint needs a `summary` and a group in `API_GROUPS` (`app.ts`), so `/docs` stays complete.
- Every read and change of time takes a person, from `request.caller`. Never read `events`, `marks`, or `entries` without one, and test new endpoints with two people. `null` means data from before the first account.
- Owners and admins cannot see other people's time, except accepted entries that person submitted for review on a project with `needsReview`. `VISIBLE` in `work.ts` is the only place that decides this.
- The web app signs in with a cookie. Devices use tokens, which only add: no accounts, devices, people, catalog, or changes to entries, notes, or commits (`signInOnly`). They read `GET /v1/timer-tasks`, and time from the last two days (`checkRecent`).
- An AI agent's token (`caller.agent`) is not a device's: it ends, reads 35 days, and only starts and stops timers and adds notes, under its own name unless `forPerson`. `/events` refuses it. Check new endpoints for devices against `checkAgent` and `asItself`.
- A GitHub token goes only to `api.github.com`. Never return it, log it, or put it in a backup.
- `recordingOf`, which says when devices last recorded, is only for the person themselves.
- What a person sees of the catalog comes from `work.catalog(person)`. Someone not on a `membersOnly` project gets "not found" for it, never "not allowed", and its repos do not join their time to it. What their own time is linked to stays visible to them.
- Rates are a history in `project_rates`, sent only to people with `projects.manage`. Agent time and time to accept are never worth anything.
- A meeting never becomes time by itself. Never store or log meeting names or the calendar's address, and never return the address. `calendar.ts` reads public HTTPS addresses only, and checks each redirect: keep that, or it can be used to reach the private network.
- A start whose task is gone is saved without the task. Never refuse recorded time over a link.
- Backups hold everyone's time. The server makes them each day and the command line at any time, but the web app only shows whether they work. Never let it read or download one. A failed copy (`KAVRI_BACKUP_COPY`) counts as a failed backup, and a missing copy folder is never made. `backup.ts` must not open the database through `Store`, which upgrades it.
- Zach hosts Kavri behind Traefik. Do not rely on fixed addresses or a direct connection.
- Check permissions with `permissionsOf`, not role names. Anything that changes someone's account goes through `target` in `accounts.ts`, and any role given through `mayGive`. They use `mayManage`: only an owner may touch owners and admins, or an admin could take over the server.
- Note every change to an account with `notePersonChange`, never with an email, link, or token. Never show owners or admins when someone's device connected, since that tells when they work.
- A change of role ends that person's password links, since whoever made one may not manage the new role.
- Every change to what people share, to an account, to sign-in, or to a server setting is noted in the audit log: `store.audit.add` (or `notePersonChange`) inside the same `store.together` as the change, so neither is saved alone. `audit_log` is only ever added to, and triggers refuse the rest. A new action needs its sentence in `audit-text.ts`.
- The audit log never holds tracked time, changes to a person's own time, the words of a review, emails, links, codes, tokens, or network addresses. Never note a failed sign-in for an unknown email: people type passwords there. What it shows about a person is said on My profile, so keep that in step.
- Records link the way "How everything connects" in the spec says, in the database and on screen. Change the spec first if a link has to change.
- Review is a setting on a project, off by default, and never on tasks. Time that no project asks to review never needs an OK. Call it review, not approval, and call drafts "to accept".
- `GET /v1/time` has only saved entries, and recorded time is saved some minutes after it ends. A page that adds up time takes it from `useTime`, which has the person's own from the review, or its numbers fall behind Reports.
- The day a week starts on (`firstDay`) is only how one person sees the Timesheet, Reports, and the gaps on the Review page. Plans, reviews, and Dashboards always go from Monday (`mondayText`), so a week on screen can touch two of them (`mondaysIn`).
- Gaps come from `gapsOf` in `day.ts`, on the Review page and in the line above the timesheet, so their numbers agree. They are only ever the person's own, and at most `GAP_UP_TO_MS`, as in the sidebar. "Not work" is kept in the browser and never changes time.
- A work week hides a weekend day only when it has no time (`workDays`). Never hide time that a total or "Accept all" counts.
- A reviewed week can be submitted again only when it has accepted time outside the range that was reviewed. Turning review off ends that range at its last entry, which makes room for later time.
- Submitted time is locked. Any new way to change an entry or its project must check `isLocked` or `lockedOn`.
- A task sets the project of its time. Save links through `work.settle`, so they cannot disagree. Changing a link is not a correction.
- A number that adds up time opens the entries behind it (`DrillRow` in `drill.tsx`), from the same list it was added up from, so the two always agree. Never link to someone else's timesheet.
- The list behind a number says once what its entries share (`sharedBy`), and joins those that touch and say the same (`stretchesOf`). That is only how they are shown: a joined line adds up its entries, never its span, and nothing is joined where entries can be selected.
- Going back finds a page as it was left (`useRemembered`), kept in the browser's history. A link starts afresh.
- Pages get what they share from `useShared`, load with `useLoad`, and save with `useChange`.
- The page shows GitHub repos without `github.com/`. Turn what someone types back with `keyFrom`, or `repoFrom` for the repos of a project, or its time ends up under a second label.
- One repo under several names is only ever suggested, never combined, since forks share a first commit. `repos.ts` shows a person names from their own devices only. The ID travels in `PUT /v1/repos`, never on recorded time.
- Kavri was called Tymora until December 2026. The old name stays only where it finds data from then: `useOldName`, `OLD_COOKIE`, `OLD_LOOK_KEY`, `old-name.ts`, and `scripts/move-from-tymora.sh`.

## Known gaps

- A stop from the web app, from an app of an older version, or from the CLI for a timer whose start is not waiting there, ends whichever timer ran at that moment. If the CLI was offline, that can be one of another device.
- A stolen device token can still add activity and timers for any day, and read the last two days.
- Time, notes, names, and emails are readable in the database, so the server's disk should be encrypted. Without `KAVRI_SECRET_KEY`, the key for the secrets is a file next to the database. Backups leave out the GitHub tokens.
- Passkeys made with v0.2.1 or older in Proton Pass cannot sign in, and have to be made again. Whether new ones work is untried on a real device. GitHub is untried with a real account.
- Sessions of one AI agent that run side by side share a timer.
- The browser extension's token and waiting activity are encrypted, but only for as long as the browser keeps its key. Firefox forgets an extension loaded by hand when it closes. Where the browser cannot tell when the computer was last used, such as on some Linux desktops, an open page can count with nobody there.
- Tries at a password are counted in memory, per account. Someone who can reach the server can lock an account's sign-in for 15 minutes. A passkey still works then. `deploy/compose.yaml` has an optional limit per address.
- Projects are visible to everyone until an owner limits them. Names of work types are always visible.
- Calendars on a private network cannot be read.
- macOS is not tested or built on GitHub, since its Macs were never free. To turn it back on, see `ci.yml` and `release.yml`.
- Release files other than the Firefox extension are not signed, so Windows may warn about the `kavri` command.
- The CLI's token is in the OS keychain on Linux and macOS, and encrypted for the account on Windows. Untried on a real Mac. `--no-keychain` keeps it in a file only the user can read.
- An app connected over plain HTTP before signing in was needed stays connected.
- The simple screen for phones needs the server: it neither opens nor keeps a tap offline. It is untried on a real phone.
- Reminders need the page open in a tab, and most phones cannot show them.
- A note or commit deleted on the timesheet is only hidden, like deleted time. "Delete for good" on its time, or on its days, removes it.
- Commits are noticed only while VS Code is open. A commit whose message was changed takes the earlier one's place by its author time, so both show if they reached the server together, or if the author time was reset.
- The server reads every timer mark to work out timers. Fine for years of one person's use, not for many people.
- Backups hold password hashes and the keys for authenticator codes, which stay encrypted in them. They stay in on purpose: without them, a restore would turn two-factor off for everyone.
- VS Code's `state.json` (the running timer and the last repo) and the CLI's list of tasks are not encrypted, only private to the user. Where VS Code cannot keep secrets, records that waited across a restart cannot be read again.
- Backups are encrypted only when `KAVRI_SECRET_KEY` or `KAVRI_BACKUP_PASSWORD` is set, and copied to another disk only when `KAVRI_BACKUP_COPY` is.
- Deleting for good does not reach older backups, or the copies kept before an update or a restore. A device that was offline can still upload activity from days that were deleted.
- No HTTPS in the server. Use Traefik (see the README), a VPN, or another reverse proxy before changing `KAVRI_HOST` or the port binding in `compose.yaml`.
- `GET /v1/sessions` reads one day either side of the range, so unbroken activity longer than a day would be cut.
- Breaks shorter than the away limit count as work. Calls and reading without touching anything look like being away.
- Reading the last input is untried on real Windows and Linux desktops, and most Wayland desktops other than GNOME do not tell. There, and in remote windows, breaks shorter than the idle time count, and VS Code keeps a window "active" for as long as a task shows progress, so time can run on for hours with nobody there.
- In remote VS Code windows the extension runs on the remote machine, which must be able to reach the server.
- `@vscode/vsce` (packaging only) asks for a `minimatch` with a moderate advisory, so `overrides` in `package.json` gives it a newer one. Drop that once `vsce` asks for it itself. Never run `npm audit fix --force`: it goes back to `vsce` 3.9.1, which has high advisories.
