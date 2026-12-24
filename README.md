# Tymora

A self-hosted time tracker that captures dev work automatically. Early prototype.

So far this repo holds the shared core, which turns raw activity into sessions, a small server that stores activity and returns those sessions, a VS Code extension that records it, a page to review each day, and a command line tool for timers and notes.

## Get started

Needs Node 22.13 or newer.

```sh
npm install
npm run check   # build, types, and tests
```

## Run the server

```sh
npm run server -- device add laptop   # shows a token once; save it
npm run server                        # http://127.0.0.1:4170
```

| Endpoint | What it does |
| --- | --- |
| `GET /health` | Says the server is up |
| `GET /openapi.json` | Describes the API |
| `POST /v1/events` | Saves activity. Sending the same event twice is safe |
| `GET /v1/sessions?from=&to=` | Returns draft sessions, idle gaps, and rejected events |
| `POST /v1/marks` | Starts or stops a timer, or adds a note. Safe to repeat |
| `GET /v1/timer` | Returns the running timer and the last one that ended |
| `GET /v1/review?from=&to=` | Returns what is left to review and what was decided |
| `PUT /v1/entries/:id` | Accepts, merges, relabels, or deletes time |
| `DELETE /v1/entries/:id` | Undoes a decision |

Times are UTC milliseconds. The `/v1` endpoints need `Authorization: Bearer <token>`.

- `npm run server -- device list` and `device revoke <id>` manage devices.
- `TYMORA_DB`, `TYMORA_HOST`, and `TYMORA_PORT` change the database file, address, and port.
- The server listens on this computer only. It has no HTTPS of its own, so put it behind a VPN or an HTTPS reverse proxy before you change `TYMORA_HOST`.
- Any active token can read all sessions. This prototype is for one person.
- To back up, stop the server and copy the `data` folder.
- Node prints a warning that its built-in SQLite is experimental. That is expected.

## Record from VS Code

See [apps/vscode/README.md](apps/vscode/README.md) to install the extension and connect it.

## Review your day

With the server running, open http://127.0.0.1:4170 and paste a device token made with `npm run server -- device add browser`.

- **Accept** keeps a session as it is. **Accept all** does the whole day, agents included.
- **Relabel** changes the repo or branch, and accepts it.
- **Merge** joins the sessions you select. It covers everything between them, gaps included, and shows how much time that adds.
- **Delete** leaves time out of your totals. The activity itself stays in the database.
- **Undo** puts recorded time back up for review.

Agent time has its own section and total.

## Timers and notes

Install the command, then connect it with a token from `npm run server -- device add cli`:

```sh
npm install -g ./apps/cli
tymora connect
```

| Command | What it does |
| --- | --- |
| `tymora start` | Starts a timer for the git repo and branch you are in |
| `tymora start Client call` | Starts a timer with your own label. `--branch` adds a branch |
| `tymora stop` | Stops it |
| `tymora status` | Shows it |
| `tymora note Fixed rounding` | Adds a note to your day |

- Starting a timer stops the last one.
- A stopped timer waits in the daily review. It takes the place of recorded activity at the same time.
- If the server cannot be reached, commands are saved and sent by the next one. `status` then ends with code 1.
- `--json` prints one JSON object. `--agent <name>` keeps an agent's timer and notes apart from yours.
- Scripts can set `TYMORA_URL` and `TYMORA_TOKEN` instead of using `connect`.

The command links to this folder, so keep it. `npm run package -w @tymora/cli` makes a standalone file for another computer of the same kind.

## How sessions work

| Rule | Default |
| --- | --- |
| A silence longer than this ends a session at the last activity | 15 minutes |
| A shorter detour to another repo or branch is folded into the surrounding work | 1 minute |
| Events further ahead of the server clock than this are set aside and reported | 2 minutes |

- Switching repo or branch starts a new session. Time up to the switch goes to the earlier work.
- All of a person's devices share one stream, so time is never counted twice.
- Each agent has its own stream, kept apart from the person's time.
- Sessions that cross midnight stay whole. `splitByDay` divides them for reports.

The defaults are in `packages/core/src/sessions.ts`.

`packages/core` must stay free of Node, browser, and VS Code code, so every client can use it.

## Next

Two weeks of real use, to check that automatic sessions can be trusted.

The full plan is in `docs/spec.md`. Notes for Claude Code are in `CLAUDE.md`.
