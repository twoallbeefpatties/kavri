# Project review — December 26, 2026

> A second review on December 28, 2026 found real bugs that this one missed, in accounts, imports, rates, the extensions, and the command line. Read the verdict below as what this review found, not as proof that there was nothing.

A full review of the Kavri repository for bugs and issues across every area — correctness, security, rule compliance, and robustness — plus a short tech-debt section. Every source area was read in full, and every rule in `CLAUDE.md` was checked against the code rather than taken on trust.

- **Baseline:** HEAD `0e022398ad8b2bb028c6c591089743a0b4da0f02` plus 34 uncommitted files from a parallel piece of finished work. Those files were left untouched.
- **Exclusion:** limitations documented under "Known gaps" in `CLAUDE.md` are accepted, deliberate decisions and are not reported as bugs here.
- **Follow-up pass:** the same day, two commits landed on top of the baseline — `aeabe47` ("Refactor and remove time-off functionality", 37 files, +343/−573) and `e28601b` (docs for import retry, agent tokens, password codes). They were reviewed incrementally; see the section near the end.

## Verdict

**No Critical, High, or Medium bugs were found.** One Low finding (a consistency note), since resolved by the follow-up commits. All automated checks pass on the reviewed tree:

| Check | Result |
|---|---|
| `npm run check` (build + typecheck + unit tests) | ✓ build, ✓ typecheck across all workspaces, 52 test files, 628 passed, 2 skipped |
| `npm run test:browser` (Chromium e2e) | ✓ 102 passed |
| `npm audit` | ✓ no advisories |
| TODO/FIXME markers | none anywhere |

(Unit and e2e counts are from the follow-up tree, `e28601b`; the baseline pass ran 626 unit and 101 e2e.)

## Findings

### Low-1 — `Store` bypasses the injected `now` pattern in two places (resolved in `aeabe47`)

- **Where:** `apps/server/src/store.ts:879` (`createDevice`), `apps/server/src/store.ts:935` (`revokeDevice`)
- **What:** Every other `Store` method that writes a timestamp takes `now: number` as a parameter (`createUser`, `setLimit`, `notePersonChange`, `signIn`, `addPasskey`, and so on). These two call `Date.now()` directly.
- **Impact:** None on correctness — device creation and revocation are wall-clock events, not recorded time, and the values written are correct. The gap is testability: a test that advances a fake clock cannot control these two timestamps, unlike every other write in the store.
- **Suggested fix:** Add a `now: number` parameter to both methods and pass it from the call sites (defaulting to `Date.now()` there, if stable signatures matter). Append-only change; no migration.
- **Resolution:** The follow-up commits did exactly this. `createDevice` and `revokeDevice` now take `now`, every route in `accounts.ts` passes `now()` explicitly, and `accounts.test.ts` covers it. The rule that now backs this — "server's routes take the moment from `now()`, never `Date.now()`" — is scoped to routes, so the remaining `Date.now()` uses are compliant: the two store methods keep `now = Date.now()` only as a default parameter, and `main.ts:178,183` is the CLI `manageUsers` bootstrap, which is not a route.

## Candidates investigated and dismissed

Recorded here so a future reviewer does not re-chase them:

1. **Unbounded range on `GET /time?task`** — not a bug. The `onRequest` hook at `apps/server/src/work-routes.ts:80-82` refuses device tokens on this route, so only signed-in users reach it, and `VISIBLE` in `apps/server/src/work.ts` bounds whose entries they see.
2. **`changeTask` with a `before` id that does not exist** — not a bug. `apps/server/src/work.ts:492-493`: `indexOf` returns `-1` and the task is appended to the end. A safe fallback, not a crash or misplacement.
3. **`SELECT id FROM users` in `#setRepos`** — not a bug. `apps/server/src/work.ts:369` selects all user ids, but each is filtered through `isOn(id, projectId)`; consistent with the design that repo membership is decided per person.
4. **PhoneScreen scope** — verified compliant. `apps/web/src/timesheet.tsx:121` gates on `simple && place === "timesheet" && !item`, and `useSimple` (`apps/web/src/phone-screen.tsx:20,25`) is gated by `onPhone`. Only the plain timesheet address is replaced; dated links like `#timesheet/2026-01-05` open the full page, so links keep working. The e2e tests "a phone gets a simple timer" and the phone test for `timesheet/2026-01-05` both pass.

## Rule compliance verified

Highlights, grouped by the rule sets in `CLAUDE.md`. Each was checked against the code:

**Security**

- Security response headers are set only in the `onSend` hook in `apps/server/src/app.ts:273-288`; no route sets its own.
- No token logging anywhere: only hashes are stored; every `console.*` call is intentional CLI output or the injected `Io`; the CLI shows a device token once at creation, which is the only way to ever see it.
- Git remotes are cleaned with `normalizeGitRemote` before sending.
- `calendar.ts` reads public HTTPS addresses only and checks each redirect; the SSRF protection is intact.
- The GitHub token goes only to `api.github.com`; never returned, logged, or included in a backup.
- Passkeys: `KINDS` puts ES256 first; no `toJSON` on a passkey while a dialog is open; refusals are logged without the challenge or the answer.
- Accounts: changes go through `target`, `mayGive`, and `mayManage`; `notePersonChange` never carries an email, link, or token.

**Time rules**

- Totals never count deleted time: `total()` in `packages/core/src/review.ts:116-120` filters `status !== "deleted"`.
- Meetings never become time by themselves: `countMeeting` (`apps/web/src/timesheet.tsx:398`) fires only on an explicit click, and `openMeetings` (`apps/web/src/day.ts:47`) offers only uncovered portions. Covered by the e2e test "a meeting counts only once it is clicked".
- Timer starts, stops, and notes are append-only marks; late uploads go through `reopenAround`; retention refuses to touch time outside its range.

**Privacy**

- `recordingOf` is only for the person themselves; reminders never say what time is for or which device (`apps/web/src/reminders.ts`); catalog visibility goes through `work.catalog(person)`, and a `membersOnly` project answers "not found", never "not allowed"; the idle clock reads one number.

**Uploads and retries**

- Event IDs are unique per device; bulk link changes batch at 500 (`apps/web/src/link-changer.tsx:8`); CSV import derives entry IDs from the file's lines, so a file can be imported again safely.

**Web app**

- `fieldsOf` (`apps/web/src/ui.tsx:59-63`) snapshots `FormData` synchronously, so reading a field after `await navigator.credentials.create` (`apps/web/src/passkeys.tsx:98`) is safe.
- No inline styles or scripts in served HTML; no `innerHTML` or `eval`; hex colors only in `style.css` and the `look.ts` palette, with text color kept readable by `styleOf`.
- The CSV export escapes formula-leading cells with a `'` prefix (`apps/web/src/report.ts:257-261`) — the exact inverse of what the import strips — so the round trip is safe both ways. A BOM is prepended for Excel (`apps/web/src/reports.tsx:117`).
- Old-name compatibility is intact: `use-look.ts:12` handles the old `tymora.look` key.

**API surface and types**

- Every endpoint has a `summary` and matches an `API_GROUPS` regex, so `/docs` stays complete. Re-verified on the follow-up tree by dumping the built OpenAPI spec: 88 operations over 72 paths, none missing a summary or a group. (`aeabe47` removed the three time-off routes and reshaped `/v1/me/hours`; no routes were added.)
- `@types/node` and `@types/vscode` match the oldest versions in `engines`; `as any` appears only in `e2e/` test files.

## Incremental review — commits `aeabe47` and `e28601b`

The follow-up work was reviewed piece by piece against the code, the spec, and the five rules `CLAUDE.md` gained or changed. **No new findings.** What was verified:

- **Time-off removal (`aeabe47`).** The migration is appended, not edited (`DROP TABLE time_off; ALTER TABLE users DROP COLUMN days_off`), so the append-only rule holds, and `work.test.ts` proves a pre-migration database keeps its plans and hours with no `time_off`/`days_off` traces. Every code, web, and doc reference is gone; the only remaining mentions are the migration and its test. `API_GROUPS` "Planning" now matches `/v1/plans` and `/v1/people/:id/hours` only. Stale state is handled: `parseLook` in `apps/web/src/look.ts` filters saved `order`/`hidden`/`starred` through `PAGE_IDS`, so a saved look containing `timeoff` silently drops it, and an old `#timeoff` URL falls back to the timesheet like any unknown place. `HoursForm` moved to `forecast.tsx` and `freeHours` now derives free time from a person's weekly hours, matching the new spec line and the e2e test "someone's hours in a week change what they have free".
- **The `now()` rule.** See Low-1 above: routes pass `now()`, defaults and the CLI bootstrap stay, covered by a new test in `accounts.test.ts`.
- **Password change takes a code.** All six paths that set a password call `checkCode` — sign-in, the password link, `/me/password` (the new one), starting a passkey, new recovery codes, and turning two-factor off. The `code` field is optional-but-validated via the shared `body()` helper, so unknown fields are still refused; the web `PasswordForm` shows the code field when `me.twoFactor`; covered by `two-factor.test.ts` and the e2e test "changing a password asks for a code only once two-factor is on".
- **`/events` refuses agent tokens.** `app.ts` throws 403 `not_allowed` for any agent caller; `limits.test.ts` extended; README and spec updated to match ("It cannot record activity, under any name").
- **Reviewed-week resubmission.** `submitWeek` in `work.ts` re-submits a `reviewed` week only when an accepted, non-agent entry starts inside the new range but fully outside the old `[start_at, end_at)`. An entry straddling the old boundary does not unlock resubmission, which matches the rule's wording and the existing "an entry belongs to the week it starts in" semantics (`lockedOn`). Automatic entries carry `status: "accepted"` (`drafts.ts:79`; the column only allows `accepted`/`deleted`), so recorded time counts toward resubmission as intended. Turning review off trims `end_at` to the last entry (`updateProject`), making room for later time; `work.test.ts` covers off→on→later-time. The spec gained the matching rule line.
- **Repo name normalization.** New `repoFrom` in `apps/web/src/week.ts` turns typed `owner/repo` into `github.com/owner/repo` (lowercased; leaves `local/` prefixes, known labels, and other hosts alone), used by `RepoField`; `timesheet.tsx` feeds full-named project repos into `known` so forms and datalists agree. Matches the new spec line and the e2e test "a timer for a task keeps the full name of a repo that has no time yet".
- **`sendRepos` client filter.** `packages/client/src/server.ts` now drops names the server would refuse — `@`, `://`, or untrimmed — before sending, and returns `true` (no retry) when nothing is left. The filter is the exact mirror of `checkRepos` in `work-routes.ts`. Filtering can only shrink the list, so the server's 200-item cap is no easier to hit than before.
- **Import retry after a halfway failure.** `import-card.tsx` re-fetches the latest catalog, recomputes what is still missing, adds only that, and re-plans, so projects are not created twice. Entry IDs come from the file's lines, and the server skips rows it already knows, removing them from `done.ids` — so "Undo import" covers only the last attempt, exactly as the README now says. `missing` is deduped by client+project pair; the single-name project fallback in `projectFor` is pre-existing matching behavior, unchanged by this fix.
- **Whole-day import lines.** `whenOf` in `apps/web/src/import.ts` rolls a line whose start equals its end and whose stated length is at least 23 hours to the next day, matching the new spec decision row; `import.test.ts` covers it.
- **Docs (`e28601b`).** README, spec, and `CLAUDE.md` changes were diffed line by line against the code: the Admin role line, the two-factor section, the import bullets, the `/v1/events` row, the agent-token bullets, the repo/forecast/review prose, the record-link diagram (Time off removed), the decisions table (password code, whole-day import), and the layout line all match what the code does.

## Tech debt

1. **Low-1 is resolved** by the follow-up commits; nothing open remains from either pass.
2. **The Known gaps list is a strength.** It is thorough and current, and it is the best defense against re-discovering accepted limitations. Keep it maintained as-is.
3. **The `vsce`/`minimatch` override** in `package.json` is documented with its drop condition; nothing newer is needed yet.

## Coverage

Every source area was read in full:

- `packages/core`, `packages/client`
- `apps/server` — every module: app, accounts, http, access, passkeys, pairing, two-factor, store, work, work-routes, drafts, retention, backup, seal, daily, calendar, github, updates, repos, data-routes, main
- `apps/vscode`, `apps/browser`, `apps/cli`
- `apps/web` — all 53 TypeScript files plus `style.css`
- `e2e/`, `scripts/`, and the build and config files

The incremental pass read every file the two follow-up commits touched, including the full diffs of `docs/spec.md`, `README.md`, and `CLAUDE.md`, and re-ran both check suites on the result.