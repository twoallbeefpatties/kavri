import { at, expect, MONDAY, NOW, test } from "./server.js";

const shot = (name: string) => `${process.env.SHOT_DIR}/${name}.png`;

test("the Review page lists the gaps of a week, to count or put aside", async ({ page, open }) => {
  await open("timesheet");
  const line = page.locator(".gaps-line");
  await expect(line).toContainText("2 gaps between your time this week, 2h 00m in all.");
  if (process.env.SHOT_DIR) await page.screenshot({ path: shot("gaps-line"), fullPage: true });
  await line.getByRole("link", { name: "Review gaps" }).click();

  const gaps = page.getByRole("region", { name: "Gaps", exact: true });
  const rows = gaps.getByRole("list", { name: "Gaps on Monday, January 5" }).getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(gaps).toContainText(/Time in gaps2h 00m.*Gaps to look at2/);
  if (process.env.SHOT_DIR) await page.screenshot({ path: shot("gaps"), fullPage: true });

  await rows.first().getByRole("button", { name: /was not work$/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(gaps).toContainText(/Time in gaps1h 10m.*Gaps to look at1Not work1/);
  await rows.first().getByRole("button", { name: /as me\/app$/ }).click();
  await expect(page.locator(".message")).toContainText("Counted 1h 10m as me/app");
  await expect(gaps).toContainText("No gaps left in this week.");
  if (process.env.SHOT_DIR) await page.screenshot({ path: shot("gaps-done"), fullPage: true });
  await open("timesheet");
  await expect(page.locator(".gaps-line")).toHaveCount(0);

  // Kept by the browser, with a way back.
  await page.reload();
  await open("review");
  await gaps.getByText("Not work (1)").click();
  await gaps.getByRole("button", { name: /^Put back the gap/ }).click();
  await expect(rows).toHaveCount(1);
  await rows.first().getByRole("button", { name: /as something else$/ }).click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/^Repo or label/).fill("Support");
  await dialog.getByRole("button", { name: /^(Save|Add)/ }).click();
  await expect(gaps).toContainText("There are no gaps between your time in this week.");
});

test("gaps of an earlier week can be counted, and deleted time is not a gap", async ({ page, open, server }) => {
  const DAY = 86_400_000;
  const nine = Date.parse(`${MONDAY}T09:00:00Z`) - 7 * DAY;
  const save = (id: string, from: number, to: number, status: "accepted" | "deleted") =>
    server.store.putEntry(
      server.me,
      { id, status, corrected: false, actor: { type: "person" }, context: { key: "Desk" }, start: nine + from * 60_000, end: nine + to * 60_000, timeZone: "UTC" },
      [],
      nine + 8 * 3_600_000,
    );
  save("a", 0, 60, "accepted");
  save("b", 60, 120, "deleted");
  save("c", 120, 180, "accepted");
  save("d", 210, 240, "accepted");
  await open("review");
  const gaps = page.getByRole("region", { name: "Gaps", exact: true });
  await gaps.getByRole("button", { name: "Previous week" }).click();
  await expect(gaps).toContainText(/Time in gaps30m.*Gaps to look at1/);
  await gaps.getByRole("button", { name: /as Desk$/ }).click();
  await expect(gaps).toContainText("There are no gaps between your time in this week.");
  await page.locator(".message").getByRole("button", { name: "Undo" }).click();
  await expect(gaps).toContainText(/Time in gaps30m.*Gaps to look at1/);
});

test("a gap offers a meeting in it, and never work of a submitted week", async ({ page, open, server }) => {
  server.store.setCalendar(server.me, { url: "https://calendar.example.com/secret.ics", titles: true });
  await open(`timesheet/${MONDAY}`);
  await page.getByRole("button", { name: "Accept all" }).click();
  await expect(page.getByRole("button", { name: "Accept all" })).toHaveCount(0);
  const start = at(MONDAY, "00:00");
  server.store.work.submitWeek(server.me, { week: MONDAY, start, end: start + 7 * 86_400_000 }, NOW);

  await open(`review/${MONDAY}`);
  const rows = page.getByRole("list", { name: "Gaps on Monday, January 5" }).getByRole("listitem");
  await expect(rows.nth(1).getByRole("button", { name: /as me\/app$/ })).toBeVisible();
  await expect(rows.getByRole("button", { name: /as acme\/site$/ })).toHaveCount(0);
  await rows.nth(1).getByRole("button", { name: /as meeting, Planning$/ }).click();
  await expect(page.locator(".message")).toContainText("Counted 30m as Meeting");
  // What is left on both sides of the meeting is still a gap.
  await expect(rows).toHaveCount(3);
  if (process.env.SHOT_DIR) await page.screenshot({ path: shot("gaps-meeting"), fullPage: true });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  test("the gaps fit the screen", async ({ page, open }) => {
    await open(`review/${MONDAY}`);
    await expect(page.locator(".gaps .figures")).toContainText("2h 00m");
    if (process.env.SHOT_DIR) await page.screenshot({ path: shot("gaps-phone"), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
