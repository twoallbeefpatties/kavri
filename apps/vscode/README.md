# Kavri for VS Code

Tracks your time in VS Code, automatically or with timers, and sends it to your own Kavri server.

## Install

From the repo root, build the package:

```sh
npm run package -w kavri-vscode
```

In VS Code, run **Extensions: Install from VSIX...** and pick `apps/vscode/dist/kavri.vsix`. Then:

1. Set `kavri.serverUrl` if the server is not at `http://127.0.0.1:4170`.
2. Open Kavri in your browser, go to **Devices**, and choose **Add device** to get a token.
3. Run **Kavri: Connect to Server** and paste it.

Activity is recorded from the moment the extension is installed, and uploads once you connect.

## Track time

Each device uses one of two modes. Switch in the Kavri sidebar, the status bar menu, or the device settings.

- **Automatic** records while you work. You can still start a timer for a call or other work, and it takes the place of recorded activity.
- **Manual** records only while a timer you started is running. If you work for 10 minutes without one, it offers to start a timer from when you began.

The status bar shows the current session or timer. Click it for a menu to start, stop, pause, add a note, or review the day. The sidebar has the same, plus today's list with a button to start any of it again.

You can start a timer for a task from the board. **Start Timer** lists the ones that are not done, with the one on your branch first, and in manual mode the sidebar has a list to choose from. The last tasks seen can be chosen while the server is out of reach.

A timer is the same one everywhere, so you can start it here and stop it with the CLI.

## Settings

Run **Kavri: Device Settings**, or use the gear in the sidebar. They are also in VS Code's own settings under Kavri. They stay on this computer: Settings Sync does not copy them, and a repo cannot change them.

| Setting | Default |
| --- | --- |
| Mode | Automatic |
| Repos to skip (automatic) | None |
| Reminder to start a timer (manual) | After 10 minutes |
| Away for 15 minutes, or your own idle time, while a timer runs (manual) | Ask |
| Show my commits beside my time | On |
| Fill in the open repo when starting a timer | On |
| Show the time in the status bar | On |

## What it records

In automatic mode, one small record a minute while the window has focus and you are using the keyboard or mouse, plus one when you return to the window or switch repo or branch. Each holds a random ID, the time and time zone, and:

- the git remote, such as `github.com/owner/repo`, without any login details
- the branch
- the folder's name, such as `local/notes`, when there is no usable remote

Commits send the first line of the message, the commit ID, and the time, repo, and branch. Only your own are sent, only ones made while time is being recorded in this window, and never from a repo you skip. A commit is shown beside your time and never counts as time.

Timers send when they start and stop, and their label. Notes send their text. Pausing, switching to manual, or opening a skipped repo sends the time recording stopped, so the session ends there.

For a repo whose time is recorded, it also sends the ID of the first commit. That lets Kavri notice one repo under two names.

It never records code, file names, or paths.

## When uploads fail

Records are saved on this computer first and removed only once the server confirms them. The status bar shows how many are waiting. Records the server refuses are kept too; **Kavri: Retry Refused Activity** sends them again.

## Limits

- Pausing lasts until you resume, also after a restart. The status bar shows "Paused".
- The idle time that ends a session is the same on every device. Change it in the web app, under Settings.
- Commits made while VS Code is closed are not shown.
- VS Code reports you as active for up to about 100 seconds after your last key press or click, and longer while it shows progress on a task. Sessions can end that much late.
- In remote windows (SSH, containers), the extension runs on the remote machine, so the server must be reachable from there.
