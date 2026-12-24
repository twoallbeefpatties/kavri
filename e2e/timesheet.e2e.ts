import type { Page } from "@playwright/test";
import { expect, MONDAY, test, TUESDAY } from "./server.js";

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
