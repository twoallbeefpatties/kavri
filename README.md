# Tymora

A self-hosted time tracker that captures dev work automatically. Early prototype.

So far this repo holds the shared core, which turns raw activity into sessions, a small server that stores activity and returns those sessions, a VS Code extension that records it, a timesheet page to review it, run timers, and add time, and a command line tool for timers and notes.

## Run the server

With Docker, from this folder:

```sh
docker compose up --build --detach
docker compose run --rm tymora device add laptop   # shows a token once; save it
```

The server is then at http://127.0.0.1:4170. It keeps running in the background and starts again whenever Docker does. Use a separate token for each client, such as `laptop`, `browser`, and `cli`.

| To | Run |
| --- | --- |
| Update after changing or pulling code | `docker compose up --build --detach` |
| List or stop devices | `docker compose run --rm tymora device list`, or `device revoke <id>` |
| See the log | `docker compose logs --follow` |
| Stop it | `docker compose down` |

Your data is in a Docker volume called `tymora_data`, which `down` keeps. **`docker compose down --volumes` deletes it.**

To use another port, put `TYMORA_PORT=<port>` in a file called `.env` next to `compose.yaml`.

### Back up and restore

Stop the server first, so the copy is complete:

```sh
docker compose stop
docker compose cp tymora:/data/tymora.sqlite tymora-backup.sqlite
docker compose start
```

Restoring replaces everything recorded since the backup. It also brings in a `data/tymora.sqlite` made without Docker:

```sh
docker compose down
docker compose run --rm -T --entrypoint sh tymora -c 'rm -f /data/tymora.sqlite-*; cat > /data/tymora.sqlite' < tymora-backup.sqlite
docker compose up --detach
```

### Without Docker

Needs Node 22.13 or newer. This keeps its own data, in the `data` folder.

```sh
npm install
npm run server -- device add laptop
npm run server
```

`TYMORA_DB`, `TYMORA_HOST`, and `TYMORA_PORT` change the database file, address, and port. Node prints a warning that its built-in SQLite is experimental. That is expected.

## API

| Endpoint | What it does |
| --- | --- |
| `GET /health` | Says the server is up |
| `GET /openapi.json` | Describes the API |
| `POST /v1/events` | Saves activity. Sending the same event twice is safe |
| `GET /v1/sessions?from=&to=` | Returns draft sessions, idle gaps, and rejected events |
| `POST /v1/marks` | Starts or stops a timer, adds a note, or marks a pause in recording. Safe to repeat |
| `GET /v1/timer` | Returns the running timer and the last one that ended |
| `GET /v1/review?from=&to=` | Returns what is left to review and what was decided |
| `PUT /v1/entries/:id` | Accepts, merges, relabels, or deletes time |
| `DELETE /v1/entries/:id` | Undoes a decision |

Times are UTC milliseconds. The `/v1` endpoints need `Authorization: Bearer <token>`.

- The server listens on this computer only. It has no HTTPS of its own, so put it behind a VPN or an HTTPS reverse proxy before you change the address in `compose.yaml` or `TYMORA_HOST`.
- Any active token can read all sessions. This prototype is for one person.

## Record from VS Code

See [apps/vscode/README.md](apps/vscode/README.md) to install the extension and connect it.

## Timesheet

With the server running, open http://127.0.0.1:4170 and paste a device token made with `docker compose run --rm tymora device add browser`.

**Calendar** shows the week by the hour, **Week** adds it up by repo or label, and **Day** lists one day in full. Recorded time has a dashed outline until you review it.

- **Accept** keeps a session as it is. **Accept all** does the week or day on screen. Agent time is only shown, and accepted, in Day.
- **Edit** changes the repo, branch, or times, and accepts it. Recorded time you cut off goes back to review, so shorten a session and delete the rest to split it.
- **Add time** enters time by hand. It takes the place of anything recorded then, but never of time you already reviewed.
- **Start timer** and **Stop timer** work on the same timer as VS Code and the CLI.
- **Merge**, in Day, joins the sessions you select. It covers everything between them, gaps included, and shows how much time that adds.
- **Delete** leaves time out of your totals. The activity itself stays in the database.
- **Undo** takes back your last change. In Day, it also puts any reviewed time back up for review.

Agent time has its own section and total.

## Timers and notes

Install the command, then connect it with a token from `docker compose run --rm tymora device add cli`:

```sh
npm install
npm run build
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

## Develop

```sh
npm install
npm run check   # build, types, and tests
```

## Next

Two weeks of real use, to check that automatic sessions can be trusted.

The full plan is in `docs/spec.md`. Notes for Claude Code are in `CLAUDE.md`.
