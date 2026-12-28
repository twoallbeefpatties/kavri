import type { Page } from "@playwright/test";
import { codeAt } from "../apps/server/dist/two-factor.js";
import { at, expect, MONDAY, NOW, PASSWORD, test } from "./server.js";

const DAY = 86_400_000;
const message = (page: Page) => page.locator(".message");
const everyEntry = async (page: Page) => {
  await page.getByRole("button", { name: "Every entry" }).click();
  return page.locator("tbody tr:not(.day-row)");
};

test("finds entries, changes them together, and takes it back in one step", async ({ page, open }) => {
  await open("reports");
  const rows = await everyEntry(page);
  // Two on Monday and one on Tuesday are saved. The one that needs review waits, so it cannot be chosen.
  await expect(rows).toHaveCount(4);
  await page.getByLabel("Find entries").fill("me/app");
  await expect(rows).toHaveCount(3);
  await expect(page.getByRole("status").filter({ hasText: "3 entries" })).toBeVisible();

  await page.getByLabel("Select all shown").check();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
  await dialog.getByLabel("Work type").selectOption("Design");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(message(page)).toContainText("Changed 3 entries");
  await page.getByLabel("Work type", { exact: true }).selectOption("Design");
  await expect(rows).toHaveCount(3);

  await message(page).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("No entry matches.")).toBeVisible();
});

test("leaves out time that was submitted for review", async ({ page, server, open }) => {
  await open(`timesheet/${MONDAY}`);
  await page.getByRole("button", { name: "Accept all" }).click();
  await expect(page.getByRole("button", { name: "Accept all" })).toHaveCount(0);
  const start = at(MONDAY, "00:00");
  server.store.work.submitWeek(server.me, { week: MONDAY, start, end: start + 7 * DAY }, NOW);

  await open("reports");
  await everyEntry(page);
  await page.getByLabel("Select all shown").check();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator("dialog[open]").getByLabel("Work type").selectOption("Design");
  await page.locator("dialog[open]").getByRole("button", { name: "Save" }).click();
  await expect(message(page)).toContainText("Changed 3 entries. 1 entry left out");
});

test("changes entries from an opened row of a report, and the row follows", async ({ page, open }) => {
  await open("reports");
  await page.getByRole("button", { name: "Entries of me/app" }).click();
  await page.getByLabel("Select all entries of me/app").check();
  const bar = page.getByRole("region", { name: "Selected entries" });
  await expect(bar).toContainText("3 entries, 8h 30m");
  // What is out of sight is never changed.
  await page.getByRole("button", { name: "Entries of me/app" }).click();
  await expect(bar).toHaveCount(0);
  await page.getByRole("button", { name: "Entries of me/app" }).click();
  await page.getByLabel(/^Select me\/app, .*Jan 5/).first().check();
  await expect(bar).toContainText("1 entry");
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/bulk-row.png` });
  await page.getByLabel("Select all entries of me/app").check();
  await bar.getByRole("button", { name: "Edit" }).click();
  const dialog = page.locator("dialog[open]");
  await dialog.getByLabel("Repo or label").fill("Planning");
  await dialog.getByLabel("Branch").fill("spring");
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/bulk-dialog.png` });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(message(page)).toContainText("Changed 3 entries");
  await expect(page.getByRole("button", { name: "Entries of Planning" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Entries of me/app" })).toHaveCount(0);
  await message(page).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: "Entries of me/app" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Entries of Planning" })).toHaveCount(0);
});

test("edits, merges, and deletes selected time in Day, time to accept included", async ({ page, open }) => {
  await open(`timesheet/${MONDAY}`);
  const rows = page.getByRole("list", { name: "Your time" }).locator("li.item");
  await expect(rows).toHaveCount(3);
  const bar = page.getByRole("region", { name: "Selected entries" });
  const pickAll = async () => {
    for (const box of await rows.getByRole("checkbox").all()) await box.check();
  };
  await pickAll();
  await expect(bar).toContainText("3 entries, 4h");
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/bulk-day.png` });
  await bar.getByRole("button", { name: "Edit" }).click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog.getByText("Time still to accept is accepted too.")).toBeVisible();
  await dialog.getByLabel("Work type").selectOption("Design");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(message(page)).toContainText("Changed 3 entries");
  await expect(rows.filter({ hasText: "Design" })).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Accept all" })).toHaveCount(0);
  await message(page).getByRole("button", { name: "Undo" }).click();
  await expect(rows.filter({ hasText: "Design" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Accept all" })).toBeVisible();

  await pickAll();
  await bar.getByRole("button", { name: "Delete" }).click();
  await expect(rows).toHaveCount(3);
  await bar.getByRole("button", { name: "Delete 3 entries?" }).click();
  await expect(message(page)).toContainText("Deleted 3 entries");
  await expect(rows).toHaveCount(0);
  await message(page).getByRole("button", { name: "Undo" }).click();
  await expect(rows).toHaveCount(3);

  // Clearing the boxes while merging leaves nothing of it for the next selection.
  await pickAll();
  await bar.getByRole("button", { name: "Merge" }).click();
  for (const box of await rows.getByRole("checkbox").all()) await box.uncheck();
  await pickAll();
  await expect(bar).toBeVisible();
  await bar.getByRole("button", { name: "Merge" }).click();
  await expect(bar).toHaveCount(0);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/bulk-merge.png` });
  await page.locator(".merge").getByRole("button", { name: /^Merge/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("6h");
});

test("a rate shows what time is worth", async ({ page, open }) => {
  await open("reports");
  await expect(page.getByText("Billable")).toHaveCount(0);
  await open("projects");
  await page.getByRole("link", { name: "Open project" }).first().click();
  await page.getByRole("button", { name: "Edit project" }).click();
  await page.getByLabel(/^Hourly rate/).fill("80");
  await page.locator("dialog[open]").getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("$80.00 an hour")).toBeVisible();
  await open("reports");
  // Two and a half hours on Monday and six on Tuesday.
  await expect(page.locator(".figures")).toContainText("$680.00");
  await page.getByRole("button", { name: "Projects", exact: true }).click();
  await expect(page.locator("tfoot")).toContainText("$680.00");
});

test("a project can be kept to its members", async ({ page, server, open }) => {
  const names = () => server.store.work.catalog(server.sam).projects.map(({ name }) => name).sort();
  expect(names()).toEqual(["Open project", "Strict project"]);
  await open("projects");
  await page.getByRole("link", { name: "Strict project" }).first().click();
  await page.getByRole("button", { name: "Edit project" }).click();
  await page.getByLabel("Who can see it").selectOption("members");
  await page.getByLabel("Sam Example").uncheck();
  await page.locator("dialog[open]").getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Only its members see it")).toBeVisible();
  expect(names()).toEqual(["Open project"]);
});

test("a meeting counts only once it is clicked", async ({ page, open }) => {
  await open("settings/calendar");
  const card = page.locator("#calendar");
  await card.getByLabel(/^Secret address/).fill("https://calendar.example.com/private/secret.ics");
  await card.getByRole("button", { name: "Add calendar" }).click();
  await expect(card).toContainText("Reading a calendar from calendar.example.com");
  await expect(card).not.toContainText("secret.ics");

  await open(`timesheet/${MONDAY}`);
  await expect(page.locator(".day-total strong")).toHaveText("4h 00m");
  await expect(page.getByText("Planning")).toHaveCount(0);
  await page.getByRole("button", { name: /^Count 1:00 PM – 1:30 PM as meeting/ }).click();
  await expect(page.locator(".day-total strong")).toHaveText("4h 30m");
  await expect(page.getByRole("button", { name: /as meeting/ })).toHaveCount(0);
  await message(page).getByRole("button", { name: "Undo" }).click();
  await expect(page.locator(".day-total strong")).toHaveText("4h 00m");

  await open("settings/calendar");
  // The box follows what the server saved.
  await card.getByLabel(/^Show names/).click();
  await expect(card.getByLabel(/^Show names/)).toBeChecked();
  await open(`timesheet/${MONDAY}`);
  await expect(page.getByRole("button", { name: /as meeting, Planning/ })).toBeVisible();
});

test("an owner without two-factor cannot require it of others", async ({ page, open }) => {
  await open("settings/server");
  await expect(page.getByLabel(/^Require two-factor/)).toBeDisabled();
  await expect(page.locator("#server")).toContainText("Turn it on for yourself first");
  await page.getByLabel(/^Currency/).selectOption("EUR");
  await expect(page.getByLabel(/^Currency/)).toHaveValue("EUR");
});

test("nothing opens until a required two-factor is set up", async ({ page, context, server }) => {
  server.store.changeSettings({ requireTwoFactor: true });
  await context.addCookies([{ name: "kavri_session", value: server.cookie, url: server.url }]);
  await page.goto(`${server.url}/#reports`);
  await expect(page.getByRole("heading", { name: "One more step" })).toBeVisible();
  await expect(page.locator("nav")).toHaveCount(0);
  await page.getByRole("button", { name: "Turn on" }).click();
  const dialog = page.locator("dialog[open]");
  await dialog.getByLabel(/password/i).first().fill(PASSWORD);
  await dialog.getByRole("button", { name: "Continue" }).click();
  await dialog.getByText("Cannot scan it?").click();
  const secret = await dialog.getByLabel("Setup key").inputValue();
  await dialog.getByLabel(/^Code/).fill(codeAt(secret.replaceAll(" ", ""), Math.floor(NOW / 30_000)));
  await dialog.getByRole("button", { name: "Turn on" }).click();
  // The codes are shown once, so the app waits until they were seen.
  await expect(dialog.locator(".codes li").first()).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Open Kavri" }).click();
  await expect(page.locator("main h1")).toHaveText("Reports");
});

test("GitHub shows merged pull requests beside time, and names a task after its issue", async ({ page, open }) => {
  await open("settings/github");
  const card = page.locator("#github");
  await card.getByLabel("Personal access token").fill("github_pat_1");
  await card.getByRole("button", { name: "Add GitHub" }).click();
  await expect(card).toContainText("Connected as ann");

  await open(`timesheet/${MONDAY}`);
  const line = page.locator(".note", { hasText: "Merged" });
  await expect(line).toContainText("Merged #12 Round totals once");
  await expect(line.getByRole("link")).toHaveAttribute("href", "https://github.com/me/app/issues/12");
  await expect(page.locator(".day-total strong")).toHaveText("4h 00m");

  await open("tasks");
  await page.getByRole("button", { name: "Add task" }).click();
  const dialog = page.locator("dialog");
  await dialog.getByLabel("GitHub issue").fill("https://github.com/me/app/issues/7");
  await dialog.getByLabel("GitHub issue").blur();
  await expect(dialog.getByLabel("What needs doing")).toHaveValue("Totals are off by a cent");
  await dialog.getByRole("button", { name: "Add task" }).click();
  await expect(page.locator(".column li", { hasText: "Totals are off by a cent" })).toContainText("#7");
});

test("a passkey is added, signs in without a password, and can be removed", async ({ page, context, server }) => {
  // Browsers give no passkeys to an address that is a number.
  const url = server.url.replace("127.0.0.1", "localhost");
  await context.addCookies([{ name: "kavri_session", value: server.cookie, url }]);
  const chrome = await context.newCDPSession(page);
  await chrome.send("WebAuthn.enable");
  await chrome.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  await page.goto(`${url}/#profile`);
  await page.getByRole("button", { name: "Add passkey" }).click();
  const dialog = page.locator("dialog");
  await dialog.getByLabel("Name").fill("Laptop");
  await dialog.getByLabel("Current password").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("button", { name: "Remove Laptop" })).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).first().click();
  await page.getByRole("button", { name: "Use a passkey" }).click();
  await expect(page.locator("main h1")).toHaveText("My profile");
  await page.getByRole("button", { name: "Remove Laptop" }).click();
  await expect(page.getByRole("button", { name: "Remove Laptop" })).toHaveCount(0);

  await page.getByRole("button", { name: "Sign out" }).first().click();
  await page.getByRole("button", { name: "Use a passkey" }).click();
  await expect(page.getByRole("alert")).toContainText("passkey");
});

test("a passkey from a password manager's extension works", async ({ page, context, server }) => {
  const url = server.url.replace("127.0.0.1", "localhost");
  await context.addCookies([{ name: "kavri_session", value: server.cookie, url }]);
  const chrome = await context.newCDPSession(page);
  await chrome.send("WebAuthn.enable");
  await chrome.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  // Some extensions answer with a plain object that only looks like the browser's, so the browser's own toJSON refuses it.
  // They also show their question in the page, where an open dialog would keep it from being clicked.
  await page.addInitScript(() => {
    const { credentials } = navigator;
    const copy = (found: PublicKeyCredential) => {
      const { id, rawId, type, authenticatorAttachment, response } = found;
      const { clientDataJSON, attestationObject, authenticatorData, signature, userHandle } = response as AuthenticatorAttestationResponse & AuthenticatorAssertionResponse;
      const answer = attestationObject ? { clientDataJSON, attestationObject } : { clientDataJSON, authenticatorData, signature, userHandle };
      const fake = { id, rawId, type, authenticatorAttachment, response: answer, getClientExtensionResults: () => ({}) };
      return Object.setPrototypeOf(Object.defineProperties({}, Object.getOwnPropertyDescriptors(fake)), PublicKeyCredential.prototype);
    };
    const [create, get] = [credentials.create.bind(credentials), credentials.get.bind(credentials)];
    credentials.create = async (options) => {
      await new Promise((done) => setTimeout(done, 300));
      if (document.querySelector("dialog[open]")) throw new DOMException("Nobody could click", "NotAllowedError");
      return copy((await create(options)) as PublicKeyCredential);
    };
    credentials.get = async (options) => copy((await get(options)) as PublicKeyCredential);
  });
  await page.goto(`${url}/#profile`);
  await page.getByRole("button", { name: "Add passkey" }).click();
  const dialog = page.locator("dialog");
  await dialog.getByLabel("Name").fill("Manager");
  await dialog.getByLabel("Current password").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("button", { name: "Remove Manager" })).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).first().click();
  await page.getByRole("button", { name: "Use a passkey" }).click();
  await expect(page.locator("main h1")).toHaveText("My profile");
});

test("a timer for a task keeps the full name of a repo that has no time yet", async ({ page, open, server }) => {
  const project = server.store.work.addProject({ name: "New site", repos: ["github.com/acme/new-site"] }, NOW - DAY);
  const task = server.store.work.addTask(server.me, { name: "First page", projectId: project, personId: server.me }, NOW - DAY);
  await open("timesheet");
  await page.getByRole("button", { name: "Timer", exact: true }).click();
  await page.getByLabel("Task", { exact: true }).selectOption(task);
  await expect(page.getByLabel("What are you working on?")).toHaveValue("acme/new-site");
  await page.getByRole("button", { name: "Start timer" }).click();
  await expect(page.getByRole("button", { name: "Stop timer" })).toBeVisible();
  const { running } = await (await page.request.get(`${server.url}/v1/timer`)).json();
  expect(running).toMatchObject({ context: { key: "github.com/acme/new-site" }, taskId: task });
});

test("an import that failed halfway adds its projects only once", async ({ page, open, server }) => {
  await open("settings/import");
  // The page loads the list of projects again once a minute, which must not be what saves it.
  let failing = true;
  await page.route("**/v1/entries/import", (route) => (failing ? route.fulfill({ status: 200, body: "away" }) : route.continue()));
  await page.getByLabel("CSV file").setInputFiles({
    name: "time.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Date,Client,Project,Hours\n2025-12-01,Harbor,Booking,2\n2025-12-02,Harbor,Booking,1\n"),
  });
  const button = page.getByRole("button", { name: "Import", exact: true });
  await button.click();
  await expect(page.getByRole("alert")).toBeVisible();
  failing = false;
  await button.click();
  await expect(page.getByText("Added 2 entries.")).toBeVisible();
  const names = (list: { name: string }[]) => list.map(({ name }) => name);
  expect(names(server.store.work.projects()).filter((name) => name === "Booking")).toHaveLength(1);
  const { clients } = await (await page.request.get(`${server.url}/v1/catalog`)).json();
  expect(names(clients).filter((name) => name === "Harbor")).toHaveLength(1);
});

test("changing a password asks for a code only once two-factor is on", async ({ page, open, server }) => {
  const next = "a much better password";
  await open("profile");
  const form = page.locator("form", { has: page.getByRole("button", { name: "Change password" }) });
  await expect(form.getByLabel("Current password")).toBeVisible();
  await expect(form.getByLabel(/^Code/)).toHaveCount(0);

  const step = Math.floor(NOW / 30_000);
  const secret = server.store.startAuthenticator(server.me)!;
  server.store.confirmAuthenticator(server.me, codeAt(secret, step - 1), NOW, server.store.callerForSignIn(server.cookie, NOW)!.caller.signIn!);
  await page.reload();
  await form.getByLabel("Current password").fill(PASSWORD);
  await form.getByLabel("New password").fill(next);
  await form.getByLabel(/^Code/).fill(codeAt(secret, step));
  await form.getByRole("button", { name: "Change password" }).click();
  await expect(form.getByText("Password changed.")).toBeVisible();
  await expect(form.getByLabel(/^Code/)).toHaveValue("");
});

test("a number in a report opens the entries behind it, and one leads to its place in the timesheet", async ({ page, open, server }) => {
  const id = "a short/one";
  const context = { key: "github.com/me/app" };
  const entry = { id, status: "accepted" as const, actor: { type: "person" as const }, context, start: at(MONDAY, "17:00"), end: at(MONDAY, "17:02"), timeZone: "UTC", corrected: true };
  expect(server.store.putEntry(server.me, entry, [], NOW)).toBe("saved");
  await open("reports");
  await page.getByRole("button", { name: "Branches" }).click();
  const list = page.getByRole("list", { name: "Entries of me/app, No branch" });
  await expect(list).toHaveCount(0);
  await page.getByRole("button", { name: "Entries of me/app, No branch" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText("2m");
  // Anywhere on the row does the same.
  const main = page.getByRole("row", { name: /me\/app.*main/ });
  await main.getByRole("cell").first().click();
  await expect(page.getByRole("list", { name: "Entries of me/app, main" }).getByRole("listitem")).toHaveCount(3);
  // Its parts stand side by side: when, what, and how long.
  const boxes = await Promise.all([".drill-when", ".drill-what", ".drill-time"].map((part) => list.locator(part).boundingBox()));
  expect(boxes.map((box) => Math.round(box!.y))).toEqual(Array(3).fill(Math.round(boxes[0]!.y)));
  expect(boxes[0]!.x < boxes[1]!.x && boxes[1]!.x < boxes[2]!.x).toBe(true);
  await page.mouse.move(0, 0);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/report.png` });

  await list.getByRole("link").first().click();
  await expect(page.getByRole("heading", { name: "Monday, January 5" })).toBeVisible();
  const marked = page.locator(".item[aria-current]");
  await expect(marked).toHaveCount(1);
  await expect(marked).toContainText("5:00 PM");
  await expect(marked).toBeInViewport();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/marked.png` });

  // Back to the same report, not to a new one.
  await page.goBack();
  await expect(page.getByRole("button", { name: "Branches" })).toHaveAttribute("aria-pressed", "true");
  await expect(list).toBeVisible();
  // A link to the page starts afresh.
  await page.getByRole("link", { name: "Dashboards" }).click();
  await page.getByRole("link", { name: "Reports" }).click();
  await expect(page.getByRole("button", { name: "Branches" })).toHaveAttribute("aria-pressed", "false");
});

test("dashboards and reviews open the entries behind a number, and nobody else's timesheet", async ({ page, open, server }) => {
  const { store, sam, me, strict } = server;
  const save = (person: string, id: string, from: string, to: string) =>
    store.putEntry(person, { id, status: "accepted", actor: { type: "person" }, context: { key: "github.com/acme/site" }, start: at(MONDAY, from), end: at(MONDAY, to), timeZone: "UTC", corrected: true, projectId: strict }, [], NOW);
  expect([save(me, "mine", "18:00", "18:30"), save(sam, "sams", "09:00", "10:00")]).toEqual(["saved", "saved"]);
  const start = at(MONDAY, "00:00");
  store.work.submitWeek(sam, { week: MONDAY, start, end: start + 7 * DAY }, NOW);

  await open("dashboards");
  await page.getByRole("button", { name: "Entries of Strict project" }).click();
  const items = page.getByRole("list", { name: "Entries of Strict project" }).getByRole("listitem");
  const sams = items.filter({ hasText: "Sam Example" });
  await expect(sams).toHaveCount(1);
  await expect(sams).toContainText("9:00 AM");
  await expect(sams.locator(".drill-when a")).toHaveCount(0);
  // The list has half the page, and a name still fits on one line.
  expect((await sams.locator(".drill-what").boundingBox())!.height).toBeLessThan(30);
  await expect(items.filter({ hasText: "6:00 PM" }).locator(".drill-when a")).toHaveCount(1);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/dashboard.png`, fullPage: true });

  await open("review");
  await page.getByRole("button", { name: /^View Sam Example/ }).click();
  await page.getByRole("button", { name: "Entries of No task" }).click();
  const reviewed = page.getByRole("list", { name: "Entries of No task" }).getByRole("listitem");
  await expect(reviewed).toHaveCount(1);
  await expect(reviewed).toContainText("1h");
  await expect(reviewed.locator(".drill-when a")).toHaveCount(0);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/review.png`, fullPage: true });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  test("the entries behind a number fit the screen", async ({ page, open, server }) => {
    for (const [hash, name] of [["dashboards", "Open project"], [`dashboards/${server.me}`, "Open project"], ["reports", "me/app"]] as const) {
      await open(hash);
      await page.getByRole("button", { name: `Entries of ${name}` }).first().click();
      await expect(page.getByRole("list", { name: `Entries of ${name}` }).getByRole("listitem")).toHaveCount(3);
      const { wide, room } = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth, room: document.documentElement.clientWidth }));
      expect(wide).toBeLessThanOrEqual(room);
      if (hash === "dashboards") {
        const people = page.locator("section", { has: page.getByRole("heading", { name: "By person" }) }).locator(".scroll");
        expect(await people.evaluate((table) => table.scrollWidth - table.clientWidth)).toBe(0);
      }
      // What it is for has the whole width, and how long it took is not off the side.
      const [what, time] = await Promise.all([".drill-what", ".drill-time"].map((part) => page.locator(part).first().boundingBox()));
      expect(what!.width).toBeGreaterThan(200);
      // A time never breaks in two.
      for (const when of await page.locator(".drill-when").all()) expect((await when.boundingBox())!.height).toBeLessThan(30);
      expect(time!.x + time!.width).toBeLessThanOrEqual(room);
      if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/phone-${hash.replace(/\W.*/, "-one")}.png`, fullPage: true });
    }
  });
});

test("a timer that just stopped counts on Dashboards and Projects at once, the same as in Reports", async ({ page, open, server }) => {
  const { device } = server.store.createDevice("desk", server.me);
  const shared = { timeZone: "UTC", actor: { type: "person" as const } };
  server.store.addMarks(
    device.id,
    [
      { ...shared, id: "start", kind: "start", at: NOW - 3 * 60_000, context: { key: "github.com/me/app" } },
      { ...shared, id: "stop", kind: "stop", at: NOW - 60_000 },
    ],
    NOW - 60_000,
  );
  await open("dashboards");
  await expect(page.locator(".figures > div").first()).toContainText("8h 32m");
  await expect(page.getByRole("row", { name: /Open project/ })).toContainText("8h 32m");
  await open("projects");
  await expect(page.getByRole("row", { name: /Open project/ })).toContainText("8h 32m");
  await open("reports");
  await expect(page.locator(".ring-and-key dd").first()).toHaveText("8h 32m");
});

test("in half of Dashboards, when, what, and how long share one line", async ({ page, server, open }) => {
  const design = server.store.work.catalog(server.me).workTypes[0]!.id;
  for (const [id, from, to, more] of [["x", "16:00", "16:10", { workTypeId: design }], ["y", "16:10", "16:30", { workTypeId: design }], ["z", "17:00", "17:30", {}]] as const) {
    const entry = { id, status: "accepted" as const, actor: { type: "person" as const }, context: { key: "github.com/me/app" }, start: at(MONDAY, from), end: at(MONDAY, to), timeZone: "UTC", corrected: true, projectId: server.open, ...more };
    expect(server.store.putEntry(server.me, entry, [], NOW)).toBe("saved");
  }
  await open("dashboards");
  await page.getByRole("button", { name: "Entries of Open project" }).click();
  const line = page.getByRole("list", { name: "Entries of Open project" }).getByRole("listitem").filter({ hasText: "2 entries" });
  const middles = await line.locator(".drill-when, .drill-what > *, .drill-time").evaluateAll((parts) => parts.map((part) => part.getBoundingClientRect()).map(({ top, bottom }) => (top + bottom) / 2));
  expect(middles).toHaveLength(4);
  expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(4);
  const [what, count] = await Promise.all([line.locator(".drill-what > span"), line.locator(".count")].map((part) => part.boundingBox()));
  expect(count!.x - what!.x - what!.width).toBeGreaterThan(6);
  await page.mouse.move(0, 0);
  if (process.env.SHOT_DIR) {
    await page.getByRole("button", { name: "Entries of No client" }).click();
    await page.getByRole("button", { name: "Entries of Design" }).click();
    await line.first().locator(".count").click();
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({ path: `${process.env.SHOT_DIR}/half.png`, fullPage: true });
  }
});
