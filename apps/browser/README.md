# Kavri for your browser

Records time on the sites you choose, such as code reviews on GitHub, and sends it to your own Kavri server. For Chrome, Edge, Brave, and other browsers made from Chromium, version 123 or newer. Firefox and Safari are not supported.

## Install

It is not in any store. Get `kavri-browser-….zip` from the [release](https://github.com/twoallbeefpatties/kavri/releases) your server has, and unpack it to a folder you keep. Or build it with `npm install` and `npm run build` from the repo root, which makes `apps/browser/dist`.

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Choose **Load unpacked** and pick that folder. To update, put the new files in the same folder and press reload there. The button says when it is old.
3. In Kavri, open **Devices** and choose **Add device** to get a token.
4. Click the Kavri button in your browser, open **Settings**, and enter your server's address and the token. Your browser asks to allow the address.

The server has to be updated before the extension.

## Choose sites

Nothing is recorded until you add a site. Click the button on a page and choose **Record this site**, or type one in **Settings**. Your browser asks you to allow each one.

- `github.com/acme` records only the repos of that owner. `github.com` records every repo you open there.
- **The repo a page is in** uses the same name as VS Code, so both count for the same project. Pages that are not in a repo are left out. On a GitLab server, only pages inside a project count, not its first page.
- **Only the site's name** is for anything else. Add that name to a project in Kavri to link its time.

The button shows a dot while it records, and **!** when something needs you.

## What it records

One small record a minute while the page is in front and you are using the computer, plus one when you come to it or leave it. Each holds a random ID, the time and time zone, and the repo or the site's name.

- Never the full address, the title, or anything on the page. No script runs in any page.
- Your browser does not tell it the address of any site you did not add. When you click its button, it sees that one page, to suggest the site.
- Private windows are never recorded.
- To notice breaks, it asks the browser how long ago the computer was last used, in any app. That is one number. When you leave for 2 minutes or more near recorded time, and when you come back, it sends the time.

## Limits

- Its **Pause** is its own. Pausing VS Code does not pause it, and the other way round.
- Work on one repo shows as separate rows for VS Code, which knows the branch, and the browser, which does not.
- On some Linux desktops, the browser cannot tell when the computer was last used. A page left open could then count while you are away. Check your first days.
- The token is kept in the browser's own storage on this computer, which is not encrypted. Remove the device in Kavri if you lose the computer.
