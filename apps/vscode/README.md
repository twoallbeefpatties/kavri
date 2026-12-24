# Tymora for VS Code

Records when you work in VS Code, with the repo and branch, and sends it to your own Tymora server.

## Install

From the repo root, build the package:

```sh
npm run package -w tymora-vscode
```

In VS Code, run **Extensions: Install from VSIX...** and pick `apps/vscode/dist/tymora.vsix`. Then:

1. Set `tymora.serverUrl` if the server is not at `http://127.0.0.1:4170`.
2. Create a token with `docker compose run --rm tymora device add <name>`, or `npm run server -- device add <name>` without Docker.
3. Run **Tymora: Connect to Server** and paste it.

Activity is recorded from the moment the extension is installed, and uploads once you connect.

## What it records

One small record a minute while the window has focus and you are using the keyboard or mouse, plus one when you return to the window or switch repo or branch. Each holds a random ID, the time and time zone, and:

- the git remote, such as `github.com/owner/repo`, without any login details
- the branch
- the folder's name, such as `local/notes`, when there is no usable remote

It never records code, file names, or paths.

## When uploads fail

Records are saved on this computer first and removed only once the server confirms them. The status bar shows how many are waiting. Records the server refuses are kept too; **Tymora: Retry Refused Activity** sends them again.

## Limits

- VS Code reports you as active for up to about 100 seconds after your last key press or click, and longer while it shows progress on a task. Sessions can end that much late.
- In remote windows (SSH, containers), the extension runs on the remote machine, so the server must be reachable from there.
