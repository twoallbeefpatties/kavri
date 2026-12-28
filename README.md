<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logo/kavri-logo-on-dark.svg">
    <img src="docs/brand/logo/kavri-logo.svg" alt="Kavri" height="72">
  </picture>
</p>

A self-hosted time tracker that captures dev work automatically. Early prototype.

It has a server with a web app for your timesheet, reports, projects, and team, extensions that record your work in VS Code and on the sites you choose in your browser, and a `kavri` command for timers and notes, which AI agents can use too.

## Run the server

With Docker, from this folder:

```sh
docker compose up --build --detach
```

Open http://127.0.0.1:4170 and create your account. The first one owns the server, and takes over any time recorded before there were accounts. The server keeps running in the background and starts again whenever Docker does.

Then add each thing that records time, such as VS Code on your laptop, under **Devices**. Each app opens this server's own page, where you sign in and allow it. Nothing has to be copied or pasted.

| To | Run |
| --- | --- |
| Update after changing or pulling code | `docker compose up --build --detach` |
| Replace a forgotten password | `docker compose run --rm kavri user link <email>`, then open the link |
| Add, list, or stop devices | `docker compose run --rm kavri device add <name>`, `device list`, or `device revoke <id>` |
| See the log | `docker compose logs --follow` |
| Stop it | `docker compose down` |

Your data is in a Docker volume called `kavri_data`, which `down` keeps. **`docker compose down --volumes` deletes it.**

To use another port, put `KAVRI_PORT=<port>` in a file called `.env` next to `compose.yaml`.

### People

| Role | Can |
| --- | --- |
| User | Track their own time |
| Admin | Also manage users, clients, projects, rates, and plans, and review time |
| Owner | Also manage admins and other owners, backups, and server settings |

Owners and admins add people under **Team**, and send each one a link to choose a password. Each person has a page there to change their name, email, role, and projects, reset their password, sign them out, remove a lost device, or turn off the account. Turning it off keeps their time. After that, an owner can delete the person with everything they recorded, for good. **What was changed** lists who did what to accounts, and the [audit log](#audit-log) has the rest. Kavri does not send email. Everyone has their own time and devices. A project can be limited to its members, so that others do not see it, its tasks, or its client. The app shows no one else's, with one exception: owners and admins see time that someone submits on a project that needs review. Whoever runs the server can still read its database file, and an owner or admin who resets someone's password could use the link themselves. That signs the person out, and is listed.

### Audit log

**Audit log** shows owners and admins who changed what, and when: accounts, sign-ins and failed tries, passwords and two-factor, devices, clients, projects, rates, tasks, plans, reviews, and server settings. Most changes also show what was there before.

- Find lines by word, person, kind, or day.
- **Export for spreadsheet** (CSV) and **Export as JSON** give everything the filter leaves, not only the page you see. Each export is listed too.
- Changes made with the `kavri` command on the server are listed as "The command line".
- Nothing in Kavri changes or deletes a line, also when a person is deleted. Restoring a backup is the one exception: it brings back the log as it was then, with a line that says so. Someone with access to the database file still could, so export the log now and then if you need proof of it elsewhere.
- It never holds tracked time, or changes someone makes to their own time. It also leaves out emails, links, codes, tokens, and network addresses. A failed try with an email that has no account is not listed, since people type passwords there by mistake.

It starts with the version that added it. Earlier changes to accounts are carried over.

### Back up and restore

When an update changes the database, the server first saves a copy next to it, named like `kavri.sqlite.before-v5`.

#### If you ran it as Tymora

Kavri was called Tymora until December 2026, and Docker keeps data under the project's name. Run this once instead of `docker compose up`. It stops the old server, copies its data, and starts Kavri. The old volume is not changed.

```sh
./scripts/move-from-tymora.sh
```

Then install the new VS Code extension and sign in again, since VS Code sees it as a different extension. It brings over anything not uploaded yet, and offers to uninstall the old one. In `.env` and scripts, `TYMORA_` is now `KAVRI_`.

#### Encryption

Put a key of your own in a file named `.env` next to `compose.yaml`, then run `docker compose up --detach`. This makes one and adds it:

```sh
echo "KAVRI_SECRET_KEY=$(openssl rand -hex 32)" >> .env
```

**Keep a copy of the key somewhere other than this server.** Restoring a backup needs it.

- It encrypts what the server has to be able to read again: the keys of authenticator apps, GitHub tokens, and calendar addresses. What was there before is encrypted at the next start. It also encrypts backups, unless `KAVRI_BACKUP_PASSWORD` is set.
- Passwords, recovery codes, and device tokens are only kept as hashes, which cannot be turned back.
- Without a key of your own, the server makes one in `kavri.sqlite.key`, next to the database. That protects a copy of only the database. Backups are then not encrypted. Once you set your own, the made one is only needed for backups from before, so you can delete it when those are gone.
- Everything else in the database, such as time, notes, names, and emails, is not encrypted by Kavri. Turn on disk encryption on the server for that.
- If the key is lost, stop the server, run `docker compose run --rm kavri forget-secrets`, and start it again. Two-factor is then off for everyone, and GitHub and calendars have to be connected again. Time is not touched, but encrypted backups cannot be opened without their key.
- Going back to a version before this one also needs those set up again.

#### Backups

The server makes a backup every day and keeps the newest 14. Owners can see how they are doing in **Settings**. Set these in a file named `.env` next to `compose.yaml`, then run `docker compose up --detach`:

```sh
# Only if backups should have a password other than KAVRI_SECRET_KEY. Restoring one needs it, so keep a copy elsewhere.
KAVRI_BACKUP_PASSWORD=a-long-password-of-your-own
# Where they go. Without this, a Docker volume that is hard to copy from. On Linux, the folder must be writable by user 1000.
KAVRI_BACKUP_FOLDER=./backups
# How many days to keep. 0 turns them off.
KAVRI_BACKUP_KEEP=14
# A second folder that each backup is copied to. It only helps on another disk or computer.
KAVRI_BACKUP_COPY=/mnt/nas/kavri
```

**Without `KAVRI_SECRET_KEY` or `KAVRI_BACKUP_PASSWORD`, anyone who gets hold of a backup can read the time in it.** Set one before copies leave the server. Backups made before you set it stay readable until they are replaced.

A backup next to the database does not help if the disk fails, which is what `KAVRI_BACKUP_COPY` is for. Connect the other disk or network share on the server first, make a folder on it that user 1000 can write to, and give its path. Kavri does not sign in to other computers itself. If a copy cannot be made, **Settings** says so, it is tried again every hour, and nothing old is deleted for good until it works. To send backups to cloud storage, point a tool such as rclone at either folder.

You can also make one at any time. The server can keep running:

```sh
docker compose run --rm -T kavri backup - > "kavri-$(date +%F).backup"
```

To make sure that a backup works, before you need it:

```sh
docker compose run --rm kavri check-backup
```

It restores the newest daily backup, and its copy if there is one, into a temporary place, says what they hold, and deletes that again. The server can keep running. Give it a file, or `-`, to check another one.

A backup holds everyone's time and password hashes, so keep it private if it is not encrypted. Its two-factor keys and calendar addresses are always encrypted. It leaves out sign-ins and GitHub tokens.

Restoring checks the backup, then puts it in place of everything there now. It refuses while the server is running, and keeps the old database next to the new one:

```sh
docker compose down
docker compose run --rm -T kavri restore - < backups/kavri-2026-12-24.backup
docker compose up --detach
```

Everyone signs in again after a restore. Passwords and devices are as they were at the time of the backup, so stop again any device you had stopped since. Restoring also brings in a `data/kavri.sqlite` made without Docker.

To keep a copy of only your own data, use **Settings → Your data → Download all your data**. It is a JSON file for you to read or use elsewhere, not a backup.

### Two-factor sign-in

Turn it on in **My profile**. Signing in then takes your password and a code from an authenticator app. Changing your password takes a code too. Save the recovery codes, since each one gets you in once without your phone. Devices keep using their own tokens.

Owners can require it of everyone, in **Settings → Server**. People without it then have to set it up before they can do anything else there. Their devices keep recording.

If you lose both, an owner or admin can turn it off for you under **Team**, or on the server:

```sh
docker compose run --rm kavri user two-factor-off you@example.com
```

### Passkeys

**My profile → Passkeys** lets you sign in with your fingerprint, face, or screen lock, with no password or code. It needs an `https://` address with a name, or `localhost`, and each passkey works only at the address where you added it. Your password keeps working. Setting a new password from a link removes your passkeys.

### Deleting for good

**Delete** in the timesheet only hides time, so you can undo it. To remove it completely:

- **Delete for good**, on deleted time in Day, also removes the activity, notes, and commits recorded in it.
- **Settings → Your data → Delete days for good** removes everything on the days you choose. You see how much first.
- **Team → a person → Delete person and their time** removes someone else's account and everything in it, submitted and reviewed time too. Only an owner can, once the account is turned off. Their tasks stay, and **What was changed** and the audit log still show their name.
- **Settings → Your data → Keep recorded activity** removes the minute-by-minute record once it is older than you choose. It is kept for good unless you change this. Accepted time stays, and so does activity you have not accepted or deleted yet.

Backups made earlier still hold what you delete until they are replaced, 14 days by default. The copies the server keeps before an update (`kavri.sqlite.before-v8`) and a restore (`kavri.sqlite.before-restore-…`) stay until you remove them.

### Import from another time tracker

**Settings → Import** reads a CSV file with one line for each piece of time. Detailed exports from Harvest, Toggl, Clockify, and Kavri's own Reports work.

- You see what will be added before anything is saved, and can undo it right after.
- Lines at the same time as an entry you already have are left out. Importing the same file again adds nothing.
- Harvest exports usually have hours but no start times. Those lines go one after another from 9:00, so the lengths are right but the times are made up.
- Projects are matched by name, and by client if the file has one. An owner or admin can add the missing ones in the same step.
- If an import stops halfway, press **Import** again. What was already added is not added twice, but **Undo import** then covers only the last try.

### Behind Traefik

Kavri has no HTTPS of its own, so let Traefik add it. Copy [deploy/compose.yaml](deploy/compose.yaml) to the server. It runs the image from the latest release, so the server does not need this repo. Put a file named `.env` next to it:

```sh
KAVRI_DOMAIN=kavri.example.com
# The Docker network Traefik is on. This is the default.
TRAEFIK_NETWORK=t3_proxy
# Encrypts secrets and backups. Make one with "openssl rand -hex 32", and keep a copy elsewhere. See Encryption above.
KAVRI_SECRET_KEY=
# Copies every backup to another disk or computer. See Backups above.
KAVRI_BACKUP_COPY=/mnt/nas/kavri
# Stay on one release instead of the latest.
# KAVRI_VERSION=0.1.0
```

Then start it. Run the same line to update:

```sh
docker compose pull && docker compose up --detach
```

- On a new server, make the first account with `docker compose run --rm kavri user add <email>`. The web app only offers it on the server's own computer. Change the start of the link it prints to your address.
- Give VS Code, the browser extension, and the CLI the same `https://` address. They refuse to sign in over plain `http://`, except on the server's own computer. Only a script that sets both `KAVRI_URL` and `KAVRI_TOKEN` can use it, and then anyone on the way can read the token.
- Turn on two-factor sign-in before others can reach the address. A VPN or a limit on who can reach it is safer still.
- Kavri sends its own security headers. If your Traefik adds a `headers` middleware, its values win, so leave Kavri out of it. Look for `stsIncludeSubdomains`, `stsPreload`, `referrerPolicy`, `permissionsPolicy`, `customFrameOptionsValue`, and `accessControlAllowMethods`, also on the entrypoint, which covers every router.
- [deploy/compose.yaml](deploy/compose.yaml) has an optional limit on how often one address can try to sign in. Turn it on if Traefik sees each visitor's own address.
- A Traefik login page in front (forward auth or basic auth) also blocks VS Code, the browser extension, and the CLI, which only send a device token. An `ipAllowList` does not.

### Know when to update

An owner can turn on **Settings → Server → Look for new versions**. The server then asks GitHub once a day, and the timesheet says when a newer release is ready. It is off by default. GitHub is told nothing about your server, but sees the internet address it asks from.

The extensions and the `kavri` command compare themselves with your server, and ask nobody else. VS Code's sidebar, the browser button, and `kavri status` say when they or the server are old. In VS Code, **Install** then gets the matching version from GitHub. Copies built from source have no version to compare.

Update the server first, then the rest.

### Publish a release

Publish a release on GitHub with a tag such as `v0.1.0`. GitHub Actions then adds the extensions and the `kavri` command to the release, and builds `ghcr.io/twoallbeefpatties/kavri` for x86-64 and tags it `0.1.0`, `0.1`, and `latest`. A tag such as `v0.1.0-rc.1` does not become `latest`. Once [the stores are set up](docs/stores.md), it also sends the browser extension to the Chrome Web Store and has Mozilla sign it.

### Without Docker

Needs Node 22.13 or newer. This keeps its own data, in the `data` folder.

```sh
npm install
npm run server
```

`KAVRI_DB`, `KAVRI_HOST`, and `KAVRI_PORT` change the database file, address, and port. Node prints a warning that its built-in SQLite is experimental. That is expected.

## API

| Endpoint | What it does |
| --- | --- |
| `GET /health` | Says the server is up |
| `GET /docs` | Swagger page for browsing the API and trying calls |
| `GET /openapi.json` | The same description, for tools |
| `POST /v1/events` | Saves activity. Sending the same event twice is safe. Not for an AI agent's token |
| `GET /v1/sessions?from=&to=` | Returns draft sessions, idle gaps, and rejected events |
| `POST /v1/marks` | Starts or stops a timer, adds or changes a note or commit, marks a pause in recording, or says when you left and came back. Safe to repeat |
| `GET /v1/timer` | Returns the running timer and the last one that ended, if that is recent enough for the token to read |
| `GET /v1/timer-tasks` | Returns the tasks a timer can be started for |
| `PUT /v1/repos` | Says which first commit a repo has, so the same repo under two names can be noticed |
| `GET /v1/review?from=&to=` | Returns recorded time and entries, after accepting what is over and needs no review |
| `PUT /v1/entries/:id` | Accepts, merges, relabels, or deletes time. Web sign-in only, like the ones below |
| `DELETE /v1/entries/:id` | Undoes a decision |
| `POST /v1/entries/import` | Adds up to 500 entries, and never changes one that is there. Safe to repeat |
| `POST /v1/entries/remove` | Undoes up to 500 decisions |
| `POST /v1/entries/links` | Changes the project, task, or work type of up to 500 entries |
| `GET /v1/meetings?from=&to=&timeZone=` | Returns meetings from your calendar |
| `POST /v1/entries/:id/erase` | Deletes an entry for good, with what was recorded in it |
| `POST /v1/erase` | Deletes everything of yours in a time range for good, or counts it with `preview` |
| `GET /v1/audit?from=&to=&person=&area=&text=` | Returns the audit log, newest first, 100 lines at a time. Owners and admins only |
| `GET /v1/audit/export?format=csv` | Returns all of it as a file, or what the same filters leave. `json` works too |

The docs also cover sign-in, devices, people, clients, projects, tasks, plans, and review. "Try it out" there changes your real data.

Times are UTC milliseconds. These endpoints need `Authorization: Bearer <token>` from a device, or a signed-in browser.

- The server listens on this computer only. It has no HTTPS of its own, so put it behind a VPN or an HTTPS reverse proxy before you change the address in `compose.yaml` or `KAVRI_HOST`. Make the first account before that, since some proxies make visitors look like they are on the server's own computer.
- An AI agent's token ends by itself, adds only timers and notes, never activity, and reads the last 35 days. See [AI agents](#ai-agents).
- A device token adds activity, timers, and notes for its own person, and reads only the last two days. It cannot change or delete time, or manage devices, people, projects, or tasks.

## Install on your computer

Everything is on the [releases page](https://github.com/twoallbeefpatties/kavri/releases), under **Assets**. Take the release your server has: **Devices** in the web app links to it.

| File | What it is |
| --- | --- |
| `kavri-vscode-….vsix` | The VS Code extension. Run **Extensions: Install from VSIX...** and pick it |
| `kavri-browser-….zip` | The [browser extension](apps/browser/README.md). For Chrome, Edge, and others like them. Unpack it, then load the folder. It is in the Chrome Web Store too, for people with the link |
| `kavri-firefox-….xpi` | The same for Firefox, signed by Mozilla, so it stays and updates itself. Releases without it have only the `.zip`, which Firefox forgets when it closes |
| `kavri-linux-x64`, `kavri-linux-arm64`, `kavri-windows-x64.exe` | The `kavri` command, which needs nothing else |
| `kavri.js` | The same command for any computer with Node 22 or newer, such as a Mac. Run it with `node kavri.js` |

On Linux, put the command in a folder on your `PATH` and make it runnable, such as `install -m 755 kavri-linux-x64 ~/.local/bin/kavri`. The files are not signed, so Windows may ask first.

Releases before 0.2.0 have only the server's image.

## Record from VS Code

See [apps/vscode/README.md](apps/vscode/README.md) to install the extension and connect it.

## Record from your browser

For reviews and research outside VS Code. It records only the sites you add. See [apps/browser/README.md](apps/browser/README.md) to install it.

## AI agents

An AI agent can answer questions about your time, and track its own. In **Devices**, choose **Add device** and then **An AI agent**. The page shows the command for Claude Code. Any other agent that takes MCP servers can run `kavri mcp`, with `KAVRI_URL` and `KAVRI_TOKEN` set. The `kavri` command has to be installed there: see [Timers and notes](#timers-and-notes).

- It reads your time from the last 35 days, and sends it to whoever runs the agent's model.
- Its timers and notes are agent time, never added to yours. It can use your timer only if you allow that when you add it.
- It cannot change or delete anything, and its token ends after the days you choose.
- Two sessions of one agent share a timer. Add a device for each to keep them apart.

## GitHub

**Settings → GitHub** takes a token of yours that can read issues and pull requests. The ones you merged then show in Day, between your time, and a task can point to an issue or pull request. A branch that GitHub makes from an issue, such as `12-fix-totals`, is matched to the task for it. Nothing from GitHub ever becomes time. Without a token, tasks can still have links.

## Timesheet

**Calendar** shows the week by the hour, **Week** adds it up by repo or label (click a time to open that day), and **Day** lists one day in full. Recorded time counts by itself once you have moved on from it. On a project that needs review, it has a dashed outline until you accept it.

- **Accept** is only for projects that need review, and keeps a session as it is. **Accept all** does the week or day on screen. Agent time is only shown in Day.
- **Edit** changes the repo, branch, times, project, task, or work type, and accepts it. Recorded time you cut off is deleted, and Day lists it under Deleted.
- **Split**, in Day, cuts time in two and lets you say what the second part was for.
- A gap between sessions has buttons to count it as the work before or after it, or as something else. A line above the timesheet says how many gaps the week has, and opens them in **Review**. Your git commits from VS Code show between them, to help you remember.
- A gap, or a row that begins right after another, says why when that is known: you were away, paused, or closed VS Code.
- If a device that recorded on most days sends nothing for 2 weekdays, the timesheet says so.
- When a new week starts, last week is shown in short above the timesheet, until you read it or put it away.
- **⋯** beside a note edits or deletes it, and beside a commit deletes it. This only takes it off the timesheet. Deleting its time for good removes it from the database.
- **Long: check this** marks 5 hours or more recorded without a break, in case you were not there the whole time. It counts either way. **Edit** or **Split** it, or choose **Time is right** under ⋯.
- Meetings from your calendar are offered in Day, where you have no time. Add its secret iCal address in **Settings → Calendar**. A meeting counts only once you click it, and its name shows only if you turn that on.
- **Add time** enters time by hand. It takes the place of anything recorded then, but never of time you entered, changed, or accepted yourself.
- **Start timer** and **Stop timer** work on the same timer as VS Code and the CLI.
- **Join with the one above**, under ⋯, makes one entry of two that touch and are for the same work, such as after recording was turned off for a moment.
- Select several entries in Day to change their project, task, work type, repo, or branch together, or to merge or delete them. One **Undo** takes all of it back.
- **Merge** joins the ones you select. It covers everything between them, gaps included, and shows how much time that adds.
- **Delete** leaves time out of your totals. The activity itself stays in the database.
- **Undo** takes back your last change. In Day, it also takes back any decision, so the time is as it was recorded.

Agent time has its own section and total.

## Reports

**Reports** adds up a week, month, quarter, year, or your own dates by repo, branch, client, project, task, or work type, or entry by entry. It shows accepted time and time still to accept separately. Agent time has its own view and is never added to yours. **Every entry** can be searched. Select entries there, or in any row you open, to edit or delete them together. Entries in a week you submitted are left out. **Export for spreadsheet** saves the time on screen as a CSV file. **Written summary** turns it into a few lines of text to copy, with your commits and notes.

Click a row in **Reports**, **Dashboards**, the timesheet's **Week**, or an opened week in **Review** to see the entries behind its number. An entry of yours opens its day in the timesheet with that entry marked, and going back returns to the same numbers.

## Review

**Review** has two parts:

- **Gaps** lists the gaps of up to 4 hours between your own time, a week at a time, with the same choices as in Day. **Not work** puts one aside, such as lunch, and you can put it back later. This browser remembers that, so another one still lists it. A gap whose start or end changes is listed again.
- **Submitted weeks** has time on projects that need review, for you and for whoever reviews it.

## Projects and tasks

All of this is optional, and time never needs a project. Hide pages you do not use in **Settings**, under **Sidebar**.

- **Projects** can have a client, and list the repos and labels that belong to them. Time recorded there is then suggested for the project. Type a GitHub repo as `owner/repo`. Owners and admins add clients and projects.
- **Probably the same repo** appears on the Projects page when one repo has several names, such as `local/app` before it moved to GitHub and `github.com/you/app` after. Put them in one project, or keep them apart. Nothing is combined until you choose, since a fork looks the same. Time from before devices sent this, or from a folder that no longer exists, has to be added to the project by hand.
- **Rates** say what an hour on a project is worth, and Reports then shows amounts. A new rate counts from today, or for all time if you choose. Work types can be marked as not billable. Only owners and admins see rates, and the currency is in **Settings → Server**.
- **Members** are the people who can see a project. Everyone can, unless an owner or admin limits it.
- **Tasks** are cards on a board that everyone shares. Each has a key, such as `BOOK-12`. A branch with the key in its name, such as `book-12-reminders`, links its time to the task. You can also start a timer from a task, or choose one in **Edit**.
- **Dashboards** compares accepted time by project, client, work type, and person.
- **Forecast** plans hours for each person and project by week, and shows what is left of the hours they work in a week. Owners and admins set those hours there.

### Review

A project can need review. It is off unless an owner or admin turns it on when editing the project, so time you record for yourself never needs an OK, not even your own.

When it is on, each person submits a week of their accepted time on that project from the timesheet. An owner or admin then marks it reviewed or sends it back, under **Review**. Submitted time cannot change until it comes back. If review was turned off and on again, a reviewed week can still take time later than what was reviewed. Submit the week again then, and all of it goes back to review. You cannot take it back then, only ask for it to be sent back. Reviewers see only that time, never the rest of the week or the activity behind it.

## Look

**Settings** sets a light or dark theme, or matches your system. It also sets the color of buttons and highlights, and which pages the sidebar shows. The button at the top of the sidebar collapses it to icons. These choices stay in the browser you set them in.

**Settings → Calendar** sets the day your week starts on, and whether the timesheet shows a full week or a work week, Monday to Friday. A weekend day with time still shows in a work week, so nothing is left out of a total. This also stays in your browser. The gaps in **Review** follow it too. Dashboards, Forecast, and weeks sent for review always go from Monday, so they are the same for everyone.

On a phone, the timesheet is a simple screen: start, switch, and stop a timer, add time or a note, and fix today's time. **Full site** opens everything else, and the phone remembers that. To go back, open the menu under your initials and choose **Simple timer**. Kavri needs a connection there, and says so if a tap did not reach the server.

Press `Ctrl+K`, or `Command+K` on a Mac, to go to any page, project, or task, or to start and stop a timer. Hidden pages are there too.

**Settings → Reminders** shows a notification when your timer has run for 2, 3, 5, or 8 hours, or when a device that usually records has stopped for two working days. Kavri has to be open in a tab, over HTTPS or on the same computer. It is off by default, says nothing about what you work on, and uses no push service. Most phones cannot show these.

## Timers and notes

[Install](#install-on-your-computer) the `kavri` command, or build it as below. Then sign in with your server's address. Your browser opens to ask you, or `kavri` prints the link to open on another device:

```sh
npm install
npm run build
npm install -g ./apps/cli
kavri connect https://kavri.example.com
```

| Command | What it does |
| --- | --- |
| `kavri start` | Starts a timer for the git repo and branch you are in |
| `kavri start Client call` | Starts a timer with your own label. `--branch` adds a branch |
| `kavri start --task BOOK-12` | Starts a timer for a task. Works with your own label too |
| `kavri tasks` | Lists tasks that are not done. The one on your branch comes first |
| `kavri stop` | Stops it |
| `kavri status` | Shows it |
| `kavri note Fixed rounding` | Adds a note to your day |

- Starting a timer stops the last one.
- A stopped timer's time is saved by itself, unless its project needs review. It takes the place of recorded activity at the same time.
- If the server cannot be reached, commands are saved and sent by the next `start`, `stop`, `note`, or `status`. `status` then ends with code 1. You can still pick a task this computer has seen before.
- `--json` prints one JSON object. `--agent <name>` keeps an agent's timer and notes apart from yours.
- `connect` keeps the key it gets in the system's keychain, or on Windows encrypted for your account. Linux needs `secret-tool`, which many desktops have (`libsecret-tools` on Debian and Ubuntu). Without one, `connect` stops and says so. `kavri connect --no-keychain` keeps it in a file that only you can read, not encrypted, which suits a computer you only reach over SSH. What waits to be uploaded is encrypted the same way, or not.
- Scripts can set `KAVRI_URL` and `KAVRI_TOKEN` instead of using `connect`. Make their token under **Devices**, as **A script**. Beside a saved connection, what they could not send waits apart from yours, so it never ends up under the other account.

The command links to this folder, so keep it. `npm run package -w @kavri/cli` makes a standalone file for another computer of the same kind.

## How sessions work

| Rule | Default |
| --- | --- |
| A silence longer than this ends a session at the last activity. Change it in **Settings**. It counts for time recorded from then on, so earlier days stay as they were | 15 minutes |
| Nobody touching the keyboard, mouse, or trackpad for this long ends it too, where the computer can tell. Change it in **Settings** as well | 5 minutes |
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
npx playwright install chromium && npm run test:browser   # the pages, in a browser
```

## Next

Real use, to see whether automatic sessions can be trusted.

The full plan is in `docs/spec.md`. Notes for Claude Code are in `CLAUDE.md`.

## License

[AGPL-3.0-only](LICENSE). You can use, change, and share Kavri. If you let others use a changed copy, also over a network, you must offer them its source code under the same license.
