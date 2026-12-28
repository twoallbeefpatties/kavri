# Publishing the browser extension

Each release sends the extension to the Chrome Web Store, and has Mozilla sign it for Firefox. Both wait until they are set up here, once. Until then a release only has the zip files, as before. Test releases such as `v1.2.3-rc.1` are never sent, since stores take each version number once.

Variables and secrets go in the repo on GitHub, under **Settings > Secrets and variables > Actions**. Never put one in a file or a chat.

## Firefox

Mozilla signs the file but does not list it in its store. People install it from the release, and Firefox then updates it from there by itself.

1. Sign in at <https://addons.mozilla.org/developers/> and accept the agreement.
2. Open **Tools > Manage API Keys** and make a key.
3. Add the **JWT issuer** as the variable `FIREFOX_API_KEY`, and the **JWT secret** as the secret `FIREFOX_API_SECRET`.

The next release gets `kavri-firefox-….xpi`. The ID `kavri@kavri.local` belongs to this Mozilla account from then on, so never change it: Firefox would take it for another extension.

If signing takes longer than 15 minutes, the release goes on without the file. Mozilla has the version by then, so do not run the job again. Download the signed file from Mozilla once it is ready, name it like the others, make `firefox-updates.json` with `scripts/firefox-updates.mjs`, and add both to the release.

## Chrome

The store has to get the first version by hand, and reviews every version before it is out.

1. Register at <https://chrome.google.com/webstore/devconsole>. There is a one-time fee, and the Google account needs 2-step verification. The account's email address cannot be changed later, and people can see the contact address.
2. Publish a Kavri release first, and take its `kavri-browser-….zip`. The store wants the manifest at the top, so pack it again:
   ```
   unzip kavri-browser-*.zip && cd kavri-browser && zip -r ../chrome.zip .
   ```
   Without `zip`, `bsdtar -a -cf ../chrome.zip *` does the same as the last command.
3. Choose **New item**, upload `chrome.zip`, and fill in the listing and the privacy answers from below.
4. Under **Distribution**, choose **Unlisted** to start with: anyone with the link can install it, and it does not show up in searches. The review is the same.
5. Submit it, and wait until it is accepted.

After changing **Unlisted** to **Public** later, publish one version by hand before releases can do it again.

Then let releases do it:

1. In [Google Cloud](https://console.cloud.google.com), make a project, turn on the **Chrome Web Store API**, and make a service account. It needs no roles.
2. Make a JSON key for it, and add the whole file as the secret `CHROME_SERVICE_ACCOUNT`. Delete the file afterwards. Google may refuse keys in an organization that does not allow them.
3. In the store's dashboard, under **Settings**, add the service account's email address.
4. Add the variables `CHROME_PUBLISHER_ID`, from the same page, and `CHROME_EXTENSION_ID`, the 32 letters in the item's address.

A review can take days. If a release comes while the one before is still in review and its `chrome` job fails, cancel that review in the dashboard, or run the job again once it is over.

The copy from the store has another ID than one loaded from a folder, so it starts without your sites and sign-in. Remove the old one, or both record.

## Updates come by themselves

Browsers may update the extension before you update your server. A newer extension keeps from an older server what that one does not know, and its popup says that the server is old. So update the server soon after a release.

## What to enter in the Chrome store

**Summary**, from the manifest: Records time on the sites you choose, and sends it to your own Kavri server.

**Description**

> Kavri is a time tracker that you host yourself. This extension records time on the sites you choose, such as code reviews on GitHub, and sends it to your own Kavri server. You need a server to use it: see github.com/twoallbeefpatties/kavri.
>
> - Nothing is recorded until you add a site, and your browser asks you to allow each one.
> - It sends only the repo or the site's name, never the full address, the title, or the page.
> - Start and stop timers, for a task or your own label.
> - Say what a gap in your day was, and add notes.
> - No analytics, no ads, and nothing sent to the makers of Kavri.
>
> Open source, under the AGPL.

**Category:** Workflow & Planning. **Language:** English.

**Images:** `docs/store/screenshot.png` (1280 × 800), `docs/store/tile.png` (440 × 280), and `apps/browser/public/icon-128.png`.

**Privacy policy:** <https://github.com/twoallbeefpatties/kavri/blob/main/docs/privacy.md>

**Single purpose:** Tracks the time a person works on websites they choose, and sends it to their own Kavri server.

| Permission | Why |
| --- | --- |
| `activeTab` | When the person opens the popup, to suggest recording the site they are on, and a task whose key is on the page's tab or in its address. This is not sent |
| `alarms` | To record and upload once a minute, since the browser stops the background script in between |
| `idle` | To stop counting time when nobody is at the computer |
| `storage` | To keep the chosen sites, the settings, the sign-in, and records that wait to be sent |
| Access to sites | Optional, and asked for one site at a time when the person adds it, to see when that site is in front. Also for the address of their own server. It cannot be narrower, since nobody knows beforehand which sites and server a person has |

**Remote code:** No.

**Data collected:** tick **Web history** (the repo or name of the chosen sites, with the time), **User activity** (whether the computer is in use), and **Authentication information** (the token for the person's own server). Then confirm all three statements: nothing is sold, used for anything else, or used for credit decisions.
