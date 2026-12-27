import { expect, NOW, test } from "./server.js";

test("an owner manages someone from their own page", async ({ page, server, open }) => {
  const { store, sam } = server;
  store.createDevice("old laptop", sam);
  await open("team");
  await page.getByRole("button", { name: "Manage Sam Example" }).click();
  await expect(page.locator("main h1")).toHaveText("Sam Example");

  await page.getByLabel(/^Name/).fill("Sam Changed");
  await page.getByLabel(/^Role/).selectOption("admin");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("main h1")).toHaveText("Sam Changed");
  await expect(page.getByText("Owners and admins see every project.")).toBeVisible();
  expect(store.user(sam)).toMatchObject({ name: "Sam Changed", role: "admin", email: "sam@example.com" });

  await page.getByRole("button", { name: "Remove old laptop" }).click();
  await page.getByRole("button", { name: "Remove device" }).click();
  await expect(page.getByText("None. People add their own.")).toBeVisible();

  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page.getByLabel("Password link")).toHaveValue(/#join=join_/);
  await page.getByRole("button", { name: "Done" }).click();

  await page.getByRole("button", { name: "Turn off account" }).click();
  await page.locator("dialog[open]").getByRole("button", { name: "Turn off account" }).click();
  await expect(page.getByRole("button", { name: "Turn on account" })).toBeVisible();
  await expect(page.locator(".changes li")).toHaveCount(5);
});

test("someone added by mistake can be deleted", async ({ page, server, open }) => {
  await open("team");
  await page.getByRole("button", { name: "Add person" }).click();
  await page.getByLabel(/^Name/).fill("Typo");
  await page.getByLabel(/^Email/).fill("typo@example.com");
  await page.getByRole("button", { name: "Add and get link" }).click();
  await expect(page.getByLabel("Password link")).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Manage Typo" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Delete for good" }).click();
  await expect(page.locator("main h1")).toHaveText("Team");
  await expect(page.locator("tbody tr")).toHaveCount(2);
  expect(server.store.users()).toHaveLength(2);
});

test("projects kept to their members are chosen for each person", async ({ page, server, open }) => {
  server.store.work.changeProject(server.strict, { membersOnly: true, memberIds: [] }, NOW);
  await open(`team/${server.sam}`);
  await page.getByLabel("Strict project").check();
  await page.getByRole("button", { name: "Save projects" }).click();
  await expect(page.getByRole("button", { name: "Save projects" })).toBeDisabled();
  expect(server.store.work.catalog(server.sam).projects.map(({ name }) => name).sort()).toEqual(["Open project", "Strict project"]);
});

test("an admin manages users only", async ({ page, context, server }) => {
  const { store, url, me, sam } = server;
  store.changeUser(sam, { role: "admin" }, NOW);
  store.createUser({ name: "Uma Example", email: "uma@example.com", role: "user", passwordHash: "x" }, NOW);
  await context.addCookies([{ name: "kavri_session", value: store.signIn(sam, NOW), url }]);
  await page.clock.install({ time: NOW });
  await page.goto(`${url}/#team`);
  await expect(page.getByRole("button", { name: "Manage Uma Example" })).toBeVisible();
  await expect(page.getByRole("button", { name: "View Ann Example" })).toBeVisible();
  await page.goto(`${url}/#team/${me}`);
  await expect(page.getByText("Only an owner can change owners and admins.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Turn off|Reset password|^Save$/ })).toHaveCount(0);
  await page.goto(`${url}/#team`);
  await page.getByRole("button", { name: "Manage Uma Example" }).click();
  await expect(page.getByLabel(/^Role/)).toBeDisabled();
  await page.getByLabel(/^Email/).fill("uma.new@example.com");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => store.userByEmail("uma.new@example.com")?.role).toBe("user");
  // An address for owners only shows the first section instead.
  await page.goto(`${url}/#settings/server`);
  await expect(page.locator("#appearance")).toBeVisible();
  await expect(page.locator("#server")).toHaveCount(0);
});

test("an owner deletes someone and their time, after turning them off and typing their name", async ({ page, server, open }) => {
  const { store, sam } = server;
  store.putEntry(sam, { id: "sams", status: "accepted", corrected: false, actor: { type: "person" }, context: { key: "Desk" }, start: NOW - 7_200_000, end: NOW - 3_600_000, timeZone: "UTC" }, [], NOW);
  await open(`team/${sam}`);
  const remove = page.getByRole("button", { name: "Delete person and their time" });
  await expect(remove).toHaveCount(0);
  await page.getByRole("button", { name: "Turn off account" }).click();
  await page.locator("dialog[open]").getByRole("button", { name: "Turn off account" }).click();
  await remove.click();
  const dialog = page.locator("dialog[open]");
  const sure = dialog.getByRole("button", { name: "Delete for good" });
  await expect(sure).toBeDisabled();
  await dialog.getByLabel("Type Sam Example to confirm").fill("Sam");
  await expect(sure).toBeDisabled();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/delete-person.png` });
  await dialog.getByLabel("Type Sam Example to confirm").fill("Sam Example");
  await sure.click();
  await expect(page.locator("main h1")).toHaveText("Team");
  await expect(page.locator(".message")).toContainText("Deleted Sam Example");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await page.getByText(/^What was changed/).click();
  await expect(page.locator(".changes")).toContainText("deleted Sam Example and all their time");
  expect(store.user(sam)).toBeUndefined();
});
