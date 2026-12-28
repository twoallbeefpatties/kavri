# Kavri for VS Code

Tracks your time in VS Code, automatically or with timers, and sends it to your own Kavri server.

## Install

Get `kavri-vscode-….vsix` from the [release](https://github.com/twoallbeefpatties/kavri/releases) your server has. In VS Code, run **Extensions: Install from VSIX...** and pick it. To update later, choose **Install** in the sidebar when it says a newer version is out. It comes from the same releases on GitHub.

To build it instead, run `npm install` and `npm run package -w kavri-vscode` from the repo root, and pick `apps/vscode/dist/kavri.vsix`.

Then:

1. Choose **Sign in** in the Kavri sidebar, or run **Kavri: Sign In**, and enter your server's address.
2. Your browser opens your server. Sign in as you always do, check that it shows the same code as the Kavri sidebar, and choose **Connect**.

You have 10 minutes for that. **Devices** in the web app also has a button that opens VS Code with the address filled in. The address has to start with `https://`, unless the server is on this computer. VS Code never sees your password, and keeps the key it gets in its encrypted storage.

Activity is recorded from the moment the extension is installed, and uploads once you connect.

## Track time

Each device uses one of two modes. Switch in the Kavri sidebar, the status bar menu, or the device settings.

- **Automatic** records while you work. You can still start a timer for a call or other work, and it takes the place of recorded activity.
- **Manual** records only while a timer you started is running. If you work for 10 minutes without one, it offers to start a timer from when you began.

The status bar shows the current session or timer. Click it for a menu to start, stop, pause, add a note, or review the day. The sidebar has the same, plus today's list with a button to start any of it again.

**Pause** stops automatic recording until you resume, or for 30 minutes or an hour. If you work for half an hour in a pause that has no end, it reminds you once.

When automatic mode finds a gap of 10 minutes to 4 hours, the sidebar asks about it: **Same work**, **A call**, **Other…**, or **Leave out**. Nothing is added until you choose.

| Keys | |
| --- | --- |
| `Ctrl+Alt+K` then `T` | Start or stop a timer |
| `Ctrl+Alt+K` then `N` | Add a note |
| `Ctrl+Alt+K` then `P` | Pause or resume recording |

On a Mac, use `Cmd+Option+K`.

You can start a timer for a task from the board. **Start Timer** lists the ones that are not done, with the one on your branch first, and in manual mode the sidebar has a list to choose from. The last tasks seen can be chosen while the server is out of reach.

A timer is the same one everywhere, so you can start it here and stop it with the CLI.

## Settings

Run **Kavri: Device Settings**, or use the gear in the sidebar. They are also in VS Code's own settings under Kavri. They stay on this computer: Settings Sync does not copy them, and a repo cannot change them. If the server's address changes without signing in, nothing is sent until you sign in there.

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

In automatic mode, one small record a minute while the window has focus and you are using the keyboard, mouse, or trackpad, plus one when you come to the window, leave it, or switch repo or branch. Each holds a random ID, the time and time zone, and:

- the git remote, such as `github.com/owner/repo`, without any login details
- the branch
- the folder's name, such as `local/notes`, when there is no usable remote

Commits send the first line of the message, the commit ID, and the time, repo, and branch. Only ones under your name are sent, and only ones made while recording is on, or in manual mode while a timer runs. That includes commits an agent makes under your name. Ones from a repo you skip are never sent. A commit is shown beside your time and never counts as time.

Timers send when they start and stop, and their label or repo, branch, and task. Notes send their text. Pausing, switching to manual, or opening a skipped repo sends the time recording stopped and which of these it was, so the session ends there. When VS Code opens again, it sends when it was last open, to explain the gap, where the computer says when it was last used. Signing in sends this computer's name.

To notice breaks, it asks your computer once a minute how long ago it was last used, in any app. That is one number: it never learns which app, key, or window. When you leave for 2 minutes or more, and when you come back, it sends the time. It only does this within 2 hours of recorded work.

For a repo whose time is recorded, it also sends the ID of the first commit. That lets Kavri notice one repo under two names.

It never records code, file names, or paths.

## When uploads fail

Records are saved on this computer first and removed only once the server confirms them. Point at the status bar to see how many are waiting when something is wrong. Records the server refuses are kept too; **Kavri: Retry Refused Activity** sends them again.

## Limits

- Pausing lasts until you resume, also after a restart. The status bar shows "Paused".
- A break of 5 minutes, or 15 minutes in other apps, ends a session. Both are the same on every device. Change them in the web app, under Settings.
- Commits made while VS Code is closed are not shown.
- Calls, and reading without touching anything, look like a break. Use a timer, or fill the gap in the timesheet.
- Linux tells when it was last used on GNOME, or on X11 with `xprintidle` installed. Elsewhere, and in remote windows, only the 15 minutes count, and a task that shows progress can keep a session going while you are away. The sidebar says so.
- If this computer's clock is over 2 minutes off from the server's, the sidebar warns you. It never changes your times.
- In remote windows (SSH, containers), the extension runs on the remote machine, so the server must be reachable from there.
