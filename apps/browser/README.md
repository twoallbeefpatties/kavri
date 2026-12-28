# Kavri for your browser

Records time on the sites you choose, such as code reviews on GitHub, and sends it to your own Kavri server. For Chrome, Edge, Brave, and other browsers made from Chromium, version 123 or newer, and Firefox 142 or newer. Safari is not supported.

## Install

In Firefox, open `kavri-firefox-….xpi` from the [release](https://github.com/twoallbeefpatties/kavri/releases): in `about:addons`, choose the gear, then **Install Add-on From File**. Mozilla signed it, and Firefox updates it by itself. Older releases do not have it.

In Chrome and others like it, install it from the Chrome Web Store if you have the link, since it is not listed there. It then updates by itself. Or load it by hand: get the file for your browser from the [release](https://github.com/twoallbeefpatties/kavri/releases) your server has. Or build both with `npm install` and `npm run build` from the repo root.

**Chrome, Edge, Brave, and others like them**

1. Unpack `kavri-browser-….zip` to a folder you keep. Your own build is in `apps/browser/dist`.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and pick that folder. To update, put the new files in the same folder and press reload there. The button says when it is old.

**Firefox, without the signed file**

1. Open `about:debugging#/runtime/this-firefox`.
2. Choose **Load Temporary Add-on** and pick `kavri-firefox-….zip`, or `manifest.json` in `apps/browser/dist-firefox`.

Firefox removes it again when it closes, since this copy is not signed. Its settings and sign-in stay.

## Sign in

Click the Kavri button, open its settings, and enter your server's address. Your browser asks to allow the address, then opens your server. Sign in as you always do, check that both show the same code, and choose **Connect**. The address has to start with `https://`, unless the server is on this computer.

The server has to be updated before the extension.

## Choose sites

Nothing is recorded until you add a site. Click the button on a page and choose **Record…**, or type one in **Settings**. Your browser asks you to allow each one.

- `github.com/acme` records only the repos of that owner. `github.com` records every repo you open there.
- **The repo a page is in** uses the same name as VS Code, so both count for the same project. Pages that are not in a repo are left out. On gitlab.com, only pages inside a project count, not its first page. On a GitLab of your own whose name does not start with `gitlab.`, the first page of a project in a subgroup counts for the group.
- **Only the site's name** is for anything else. The name is what you added, so leave out any part of an address that should not be sent. Add that name to a project in Kavri to link its time.

The button shows a dot while it records, how long a timer has run, and **!** when something needs you.

## In the popup

- Start and stop a timer, for a task or your own label. If the page's title or address has a task's key, such as `BOOK-12`, that task is suggested. The title is read only when you open the popup, and never sent.
- Pause recording for a while, or until you resume.
- See today's time by repo or task, say what a gap was, and add a note. An answer about a gap can be undone for 10 seconds, and is sent only after that.

**Alt+Shift+K** opens it and **Alt+Shift+S** starts or stops a timer. You can change both in your browser. The settings also turn off recording by itself, questions about gaps, and task suggestions.

## What it records

One small record a minute while the page is in front and you are using the computer, plus one when you come to it or leave it. Each holds a random ID, the time and time zone, and the repo or the site's name.

- Never the address of the page, the title, or anything on the page. No script runs in any page.
- Your browser does not tell it the address of any site you did not add. When you click its button, it sees that one page, to suggest the site.
- Private windows are never recorded.
- To notice breaks, it asks the browser how long ago the computer was last used, in any app. That is one number. When you leave for 2 minutes or more near recorded time, and when you come back, it sends the time.

The [privacy policy](../../docs/privacy.md) says the same in full.

## Limits

- Its **Pause** is its own. Pausing VS Code does not pause it, and the other way round.
- Work on one repo shows as separate rows for VS Code, which knows the branch, and the browser, which does not.
- On some Linux desktops, the browser cannot tell when the computer was last used. A page left open could then count while you are away. Check your first days.
- The key it signs in with, your list of sites, and what waits to be uploaded are encrypted on this computer. Remove the device in Kavri if you lose the computer.
