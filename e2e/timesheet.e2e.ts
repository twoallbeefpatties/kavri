import type { Page } from "@playwright/test";
import { at, expect, MONDAY, NOW, test, TUESDAY } from "./server.js";

const row = (page: Page, times: string) => page.locator(".item", { hasText: times });
const total = (page: Page) => page.locator(".day-total strong");
const undo = (page: Page) => page.locator(".message").getByRole("button", { name: "Undo" }).click();
const choose = async (page: Page, times: string, choice: string) => {
  await row(page, times).getByRole("button", { name: /^More for/ }).click();
  await row(page, times).getByRole("button", { name: new RegExp(`^${choice}`) }).click();
};

test("only time on a project that needs review waits to be accepted", async ({ page, open }) => {
  await open(`timesheet/${MONDAY}`);
  await expect(page.getByRole("button", { name: /^Accept / })).toHaveCount(2);
  await expect(row(page, "11:20 AM").getByRole("button", { name: /^Accept/ })).toBeVisible();
  await expect(row(page, "9:00 AM – 10:30 AM")).toContainText("Recorded");
  await page.getByRole("button", { name: "Accept all" }).click();
  await expect(row(page, "11:20 AM")).toContainText("Accepted");
  await expect(page.getByRole("button", { name: "Accept all" })).toHaveCount(0);
});

test("a gap says why recording stopped", async ({ page, open, server }) => {
  const mark = { timeZone: "UTC", actor: { type: "person" as const } };
  server.store.addMarks(
    server.store.devicesOf(server.me)[0]!.id,
    [
      { ...mark, id: "p", kind: "pause", at: at(MONDAY, "10:30"), reason: "paused" },
      { ...mark, id: "c", kind: "closed", at: at(MONDAY, "12:50") },
    ],
    at(MONDAY, "13:55"),
  );
  await open(`timesheet/${MONDAY}`);
  await expect(page.locator(".gap", { hasText: "50m gap" })).toContainText("recording was paused");
  await expect(page.locator(".gap", { hasText: "1h 10m gap" })).toContainText("VS Code was closed");
});

test("a device that stopped recording is pointed out until it is dismissed", async ({ page, open, server }) => {
  const day = (back: number) => at(MONDAY, "09:00") - back * 86_400_000;
  const events = [5, 6, 7, 10, 11].map((back) => ({ id: `old-${back}`, at: day(back), timeZone: "UTC", actor: { type: "person" as const }, context: { key: "app" } }));
  const { device: other, token } = server.store.createDevice("work laptop", server.me);
  server.store.addEvents(other.id, events, day(5));
  server.store.callerForDevice(token, day(5));
  await open("timesheet");
  const notice = page.locator(".notice", { hasText: "work laptop" });
  await expect(notice).toContainText("has not connected since");
  await notice.getByRole("button", { name: "Dismiss" }).click();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".calendar")).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test("last week is summed up until it is read", async ({ page, open, server }) => {
  const [device] = server.store.devicesOf(server.me);
  const start = at("2025-12-30", "09:00");
  const events = Array.from({ length: 31 }, (_, i) => ({ id: `w${i}`, at: start + i * 120_000, timeZone: "UTC", actor: { type: "person" as const }, context: { key: "github.com/me/app" } }));
  server.store.addEvents(device!.id, events, start + 3_600_000);
  await open("timesheet");
  const line = page.locator(".notice", { hasText: "Last week" });
  await expect(line).toContainText("Last week: 1h 00m on 1 day. Most of it on Open project (1h 00m).");
  await line.getByRole("link", { name: "Read summary" }).click();
  await expect(page.getByLabel("Written summary", { exact: true })).toHaveValue(/1h 00m on 1 day/);
  await page.goBack();
  await expect(page.locator(".day-total, .calendar").first()).toBeVisible();
  await expect(line).toHaveCount(0);
});

test("delete and undo", async ({ page, open }) => {
  await open(`timesheet/${MONDAY}`);
  await expect(total(page)).toHaveText("4h 00m");
  await choose(page, "2:00 PM – 3:00 PM", "Delete");
  await expect(total(page)).toHaveText("3h 00m");
  await undo(page);
  await expect(total(page)).toHaveText("4h 00m");
});

test("edit keeps the day and cuts off what was left out", async ({ page, open }) => {
  await open(`timesheet/${MONDAY}`);
  await row(page, "2:00 PM – 3:00 PM").getByRole("button", { name: /^Edit/ }).click();
  await page.getByLabel(/^To/).fill("14:30");
  await page.locator("dialog").getByRole("button", { name: "Save" }).click();
  await expect(row(page, "2:00 PM – 2:30 PM")).toContainText("Accepted");
  await expect(total(page)).toHaveText("3h 30m");
  await undo(page);
  await expect(total(page)).toHaveText("4h 00m");
});

test("split and undo", async ({ page, open }) => {
  await open(`timesheet/${MONDAY}`);
  await choose(page, "2:00 PM – 3:00 PM", "Split");
  await page.locator("dialog").getByLabel(/^Split/).fill("14:20");
  await page.locator("dialog").getByRole("button", { name: "Split" }).click();
  await expect(row(page, "2:00 PM – 2:20 PM")).toBeVisible();
  await expect(row(page, "2:20 PM – 3:00 PM")).toBeVisible();
  await undo(page);
  await expect(row(page, "2:00 PM – 3:00 PM")).toBeVisible();
});

test("long time is pointed out until a person decides, and a normal day has none", async ({ page, open }) => {
  await open(`timesheet/${MONDAY}`);
  await expect(page.locator(".item").first()).toBeVisible();
  await expect(page.getByText("Long: check this")).toHaveCount(0);

  await page.goto(`${page.url().split("#")[0]}#timesheet/${TUESDAY}`);
  await expect(row(page, "8:00 AM – 2:00 PM")).toContainText("Long: check this");
  await expect(row(page, "8:00 AM – 2:00 PM").getByRole("button", { name: /^Split/ })).toBeVisible();
  // It counts all the same.
  await expect(total(page)).toHaveText("6h 00m");
  await page.getByRole("button", { name: "Calendar" }).click();
  await expect(page.locator(".block .long")).toHaveCount(1);

  await page.getByRole("button", { name: "Day", exact: true }).click();
  await choose(page, "8:00 AM – 2:00 PM", "Time is right");
  await expect(row(page, "8:00 AM – 2:00 PM")).toContainText("Accepted");
  await expect(page.getByText("Long: check this")).toHaveCount(0);
});

test("edit, delete, and restore a note", async ({ page, open }) => {
  await open(`timesheet/${MONDAY}`);
  const note = page.locator(".note", { hasText: "Paired" });
  await note.getByRole("button", { name: /^More/ }).click();
  await note.getByRole("button", { name: /^Edit/ }).click();
  await page.locator("dialog").getByLabel("Note").fill("Paired on the login bug");
  await page.locator("dialog").getByRole("button", { name: "Save" }).click();
  await expect(note).toContainText("Paired on the login bug");
  await undo(page);
  await expect(note).toContainText("Paired on the sync bug");

  await note.getByRole("button", { name: /^More/ }).click();
  await note.getByRole("button", { name: /^Delete/ }).click();
  await expect(note).toHaveCount(0);
  await undo(page);
  await expect(note).toBeVisible();
});

test("delete a commit", async ({ page, open }) => {
  await open(`timesheet/${MONDAY}`);
  const commit = page.locator(".note", { hasText: "Fix rounding" });
  await commit.getByRole("button", { name: /^More/ }).click();
  await commit.getByRole("button", { name: /^Delete/ }).click();
  await expect(commit).toHaveCount(0);
});

test("many commits in a row stay behind one line until it is opened", async ({ page, server, open }) => {
  const commits = ["Add tests", "Rename", "Lint"].map((text, i) => ({ id: `fff000${i}`, kind: "commit" as const, at: at(MONDAY, `09:5${i + 1}`), timeZone: "UTC", actor: { type: "person" as const }, context: { key: "github.com/me/app" }, text }));
  server.store.addMarks(server.device, commits, NOW);
  await open(`timesheet/${MONDAY}`);
  await expect(page.locator(".note", { hasText: "Lint" })).toHaveCount(0);
  await page.getByRole("button", { name: /^4 commits/ }).click();
  await expect(page.locator(".note", { hasText: "Lint" })).toBeVisible();
});

test("keys step through weeks, but not while a form is open", async ({ page, open }) => {
  await open("timesheet");
  const week = page.getByTitle("Go to a date");
  await expect(week).toContainText("Jan 5 – 11");
  await page.keyboard.press("ArrowLeft");
  await expect(week).toContainText("Dec 29, 2025");
  await page.keyboard.press("t");
  await expect(week).toContainText("This week");
  await page.locator("main .primary", { hasText: "Add time" }).click();
  await page.keyboard.press("ArrowLeft");
  await expect(week).toContainText("This week");
});

test("time that a pause cut in two joins up again", async ({ page, server, open }) => {
  const { device } = server.store.createDevice("desk", server.me);
  // Recording stopped and started again within Monday's first session.
  const shared = { timeZone: "UTC", actor: { type: "person" as const } };
  server.store.addEvents(device.id, [{ ...shared, id: "again", at: at(MONDAY, "09:30") + 30_000, context: { key: "github.com/me/app", branch: "main" } }], at(MONDAY, "09:31"));
  server.store.addMarks(device.id, [{ id: "p", kind: "pause", at: at(MONDAY, "09:30") + 1000, ...shared }], at(MONDAY, "09:31"));
  await open(`timesheet/${MONDAY}`);
  await expect(row(page, "9:00 AM – 9:30 AM")).toBeVisible();
  await choose(page, "9:30 AM – 10:30 AM", "Join with the one above");
  await expect(row(page, "9:00 AM – 10:30 AM")).toContainText("Accepted");
  await undo(page);
  await expect(row(page, "9:30 AM – 10:30 AM")).toBeVisible();
});

test("a short entry in the calendar is as tall as its time, and never covers the next", async ({ page, open, server }) => {
  const { device } = server.store.createDevice("desk", server.me);
  const shared = { timeZone: "UTC", actor: { type: "person" as const } };
  const starts: [string, string][] = [["14:00", "kavri"], ["14:12", "other"], ["14:15", "kavri"], ["14:30", "kavri"]];
  server.store.addMarks(device.id, [
    ...starts.map(([time, key], index) => ({ ...shared, id: `s${index}`, kind: "start" as const, at: at("2026-01-07", time), context: { key } })),
    { ...shared, id: "stop", kind: "stop" as const, at: at("2026-01-07", "14:51") },
  ], NOW);
  await open("timesheet");
  const boxes = await page.locator(".column").nth(2).locator(".block").evaluateAll((blocks) => blocks.map((block) => block.getBoundingClientRect()).map(({ top, bottom }) => ({ top, bottom })).sort((a, b) => a.top - b.top));
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/cal-${process.env.TAG}.png` });
  expect(boxes.length).toBeGreaterThanOrEqual(3);
  // The shortest are drawn a little taller, or there would be nothing to see.
  for (const [index, { bottom }] of boxes.slice(0, -1).entries()) expect(bottom).toBeLessThanOrEqual(boxes[index + 1]!.top + 3);
});

test("a week can start on Sunday, and still sends whole weeks from Monday for review", async ({ page, open, server }) => {
  await open("settings/calendar");
  await page.getByLabel("Week starts on").selectOption("Sunday");
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/wk-settings.png` });
  await open("timesheet");
  const days = page.locator(".day-head");
  await expect(days).toHaveCount(7);
  await expect(days.first()).toContainText("Sun 4");
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/wk-sunday.png` });

  await page.getByRole("button", { name: "Accept all" }).click();
  const bar = page.locator(".review-bar");
  await expect(bar).toHaveCount(1);
  await expect(bar).toContainText("Week of Jan 5 – 11, 2026");
  await bar.getByRole("button", { name: "Submit for review" }).click();
  await expect(bar).toContainText("is waiting for review");
  const { reviews } = await (await page.request.get(`${server.url}/v1/reviews?from=2025-12-29&to=${MONDAY}`)).json();
  expect(reviews).toEqual([expect.objectContaining({ week: MONDAY, start: at(MONDAY, "00:00"), end: at("2026-01-12", "00:00") })]);

  await open("reports");
  await expect(page.locator(".stepper")).toContainText("Jan 4 – 10, 2026");
});

test("a work week leaves out the weekend, but not the day that is open", async ({ page, open }) => {
  await open("settings/calendar");
  await page.getByRole("button", { name: "Work week" }).click();
  await open("timesheet");
  await expect(page.locator(".day-head")).toHaveCount(5);
  await expect(page.locator(".day-head").last()).toContainText("Fri 9");
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/wk-work.png` });
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(page.getByRole("columnheader")).toHaveCount(7);
  await open("timesheet/2026-01-04");
  await expect(page.locator(".strip .days button")).toHaveCount(6);
  await expect(page.locator(".strip .days button[aria-pressed=true]")).toContainText("Sun 4");
});

test("a week opens the entries behind its numbers, and going back finds it open", async ({ page, open }) => {
  await open("timesheet");
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await page.getByRole("button", { name: "Entries of me/app" }).click();
  const list = page.getByRole("list", { name: "Entries of me/app" });
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await page.mouse.move(0, 0);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/week-open.png`, fullPage: true });

  const title = page.getByRole("heading", { name: "Monday, January 5" });
  const marked = page.locator(".item[aria-current]");
  await list.locator(".drill-when a").nth(1).click();
  await expect(title).toBeVisible();
  await expect(marked).toContainText("2:00 PM");
  await expect(marked).toBeInViewport();
  await page.goBack();
  await expect(list).toBeVisible();
  await page.reload();
  await expect(list).toBeVisible();

  // The same entry opens again after leaving its day by hand.
  await list.getByRole("link").first().click();
  await expect(title).toBeVisible();
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(title).toHaveCount(0);
  await page.getByRole("button", { name: "Entries of me/app" }).click();
  await list.getByRole("link").first().click();
  await expect(title).toBeVisible();

  await page.getByRole("button", { name: "Week", exact: true }).click();
  await page.getByRole("button", { name: "6h 00m on Tue 6, me/app" }).click();
  await expect(page.getByRole("heading", { name: "Tuesday, January 6" })).toBeVisible();
});

test("a week says what entries share once, and back-to-back entries read as one until opened", async ({ page, open, server }) => {
  for (const [id, from, to] of [["x", "16:00", "16:10"], ["y", "16:10", "16:30"], ["z", "16:30", "17:00"]] as const) {
    const entry = { id, status: "accepted" as const, actor: { type: "person" as const }, context: { key: "github.com/me/app", branch: "main" }, start: at(MONDAY, from), end: at(MONDAY, to), timeZone: "UTC", corrected: true, projectId: server.open };
    expect(server.store.putEntry(server.me, entry, [], NOW)).toBe("saved");
  }
  await open("timesheet");
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await page.getByRole("button", { name: "Entries of me/app" }).click();
  const list = page.getByRole("list", { name: "Entries of me/app" });
  const lines = list.getByRole("listitem");
  await expect(page.locator(".drill .common")).toHaveText("All of it: main · Open project");
  await expect(list).not.toContainText("main");
  await expect(lines).toHaveCount(4);
  await expect(list.locator(".drill-day")).toHaveText(["Mon, Jan 53h 30m", "Tue, Jan 6"]);

  const stretch = page.getByRole("button", { name: /^3 entries, Mon, Jan 5, 4:00 PM/ });
  await expect(lines.nth(2)).toContainText("1h 00m");
  await stretch.click();
  await expect(lines).toHaveCount(7);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/week-stretch.png` });
  // One of them opens its own place, and going back finds the stretch still open.
  await lines.nth(4).getByRole("link").click();
  await expect(page.locator(".item[aria-current]")).toContainText("4:10 PM");
  await page.goBack();
  await expect(lines).toHaveCount(7);
  await stretch.click();
  await expect(lines).toHaveCount(4);
});
