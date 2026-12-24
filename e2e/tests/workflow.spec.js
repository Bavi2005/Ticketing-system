const { test, expect } = require("@playwright/test");
const { password } = require("../seed");

const details = "Water dripping beside AHU-2.\nIsolated the valve.";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

async function signIn(browser, who) {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.crashes = [];
  page.on("pageerror", (e) => page.crashes.push(e.message));
  await page.goto("/");
  await page.getByLabel("Email address").fill(`${who}@e2e.test`);
  await page.locator("input[autocomplete=current-password]").fill(password);
  await page.getByRole("button", { name: "Enter workspace" }).click();
  await expect(page.locator(".assignment-inbox")).toBeVisible();
  return page;
}
async function raise(page, title, escalation = "") {
  await page.locator(".sidebar nav").getByRole("button", { name: /raise|new|create/i }).first().click();
  await page.getByLabel("Ticket title").fill(title);
  await page.locator(".ticket-form label", { hasText: "Escalation" }).locator("select").selectOption(escalation);
  await page.getByLabel("Issue details").fill(details);
  await page.locator(".ticket-form input[type=file]").setInputFiles({ name: "leak.png", mimeType: "image/png", buffer: png });
  await page.getByRole("button", { name: "Submit service ticket" }).click();
  await expect(page.getByText(/created for Menara Test/).first()).toBeVisible();
}
async function openAssigned(page, title) {
  await page.reload();
  await page.locator(".assignment-inbox summary").click();
  await page.locator(".assignment-item", { hasText: title }).click();
  const dialog = page.locator(".ticket-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}
const assignedTo = (dialog) => dialog.locator(".ticket-facts > div", { hasText: "Assigned to" }).locator("b");

test("creation comment sits in the activity list, with later updates below it", async ({ browser }) => {
  const page = await signIn(browser, "tech");
  await raise(page, "Comment placement");
  const dialog = await openAssigned(page, "Comment placement");
  const entries = dialog.locator(".comments article");
  await expect(entries).toHaveCount(1);
  await expect(entries.first().locator("p")).toHaveText(details);
  await expect(entries.first().locator("b")).toHaveText("Tara Technician");
  await expect(dialog.getByText("Water dripping")).toHaveCount(1);
  const heading = await dialog.getByRole("heading", { name: "Activity & updates" }).boundingBox();
  expect((await entries.first().boundingBox()).y).toBeGreaterThan(heading.y);
  await expect(dialog.getByRole("heading", { name: "Attachments" })).toBeVisible();

  await dialog.getByLabel("Add an update").fill("Part ordered");
  await dialog.getByRole("button", { name: "Post update" }).click();
  await expect(entries).toHaveCount(2);
  await expect(entries.last().locator("p")).toHaveText("Part ordered");
  await dialog.screenshot({ path: "test-results/comment-placement.png" });
  expect(page.crashes).toEqual([]);
});

test("HQ assigns a ticket back to the site manager, who can send it up again", async ({ browser }) => {
  const tech = await signIn(browser, "tech");
  await raise(tech, "Hand back", "HQ");

  const hq = await signIn(browser, "hq");
  let dialog = await openAssigned(hq, "Hand back");
  await expect(assignedTo(dialog)).toHaveText("Hadi HQ (HQ)");
  await expect(dialog.getByText("Escalated", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Assign to HQ" })).toHaveCount(0);
  const back = dialog.getByRole("button", { name: "Assign back to site manager" });
  await expect(back).toBeEnabled();
  await back.scrollIntoViewIfNeeded();
  await dialog.screenshot({ path: "test-results/hq-assign-back.png" });
  await back.click();
  await expect(assignedTo(dialog)).toHaveText("Mina Manager");
  await expect(dialog.getByText("Escalated", { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Assign to HQ" })).toBeEnabled();

  const manager = await signIn(browser, "manager");
  dialog = await openAssigned(manager, "Hand back");
  await expect(dialog.getByRole("button", { name: /Assign back/ })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Assign to HQ" }).click();
  await expect(assignedTo(dialog)).toHaveText("Hadi HQ (HQ)");
  await expect(dialog.getByRole("button", { name: "Assign to HQ" })).toBeDisabled();

  dialog = await openAssigned(hq, "Hand back");
  await dialog.getByLabel("Assign technician").selectOption({ label: "Tariq Technician" });
  await dialog.getByRole("button", { name: "Save assignment" }).click();
  await expect(assignedTo(dialog)).toHaveText("Tariq Technician");
  for (const page of [tech, hq, manager]) expect(page.crashes).toEqual([]);
});

test("unsaved selections survive the 15-second refresh, then resolve and close", async ({ browser }) => {
  const tech = await signIn(browser, "tech");
  await raise(tech, "Keep my choice", "SITE_MANAGER");
  const manager = await signIn(browser, "manager");
  const dialog = await openAssigned(manager, "Keep my choice");
  const status = dialog.getByLabel("Update workflow");
  await status.selectOption("RESOLVED");
  await dialog.getByLabel("Assign technician").selectOption({ label: "Tariq Technician" });
  for (let i = 0; i < 2; i++)
    await manager.waitForResponse((r) => r.url().includes("/api/tickets/assignments") && r.ok(), { timeout: 20000 });
  await manager.waitForTimeout(500);
  await expect(status).toHaveValue("RESOLVED");
  await expect(dialog.getByLabel("Assign technician").locator("option:checked")).toHaveText("Tariq Technician");
  await dialog.getByRole("button", { name: "Save status" }).click();
  await expect(dialog.locator(".badge.resolved")).toBeVisible();
  await status.selectOption("CLOSED");
  await dialog.getByRole("button", { name: "Save status" }).click();
  await expect(dialog.locator(".badge.closed")).toBeVisible();
  expect(manager.crashes).toEqual([]);
});

test("operator keeps the original Assign to HQ control", async ({ browser }) => {
  const tech = await signIn(browser, "tech");
  await raise(tech, "Operator view", "HQ");
  const operator = await signIn(browser, "operator");
  await operator.goto("/#tickets");
  await operator.getByRole("button", { name: /All systems/ }).click();
  await operator.getByText("Operator view").first().click();
  const dialog = operator.locator(".ticket-dialog");
  await expect(dialog.getByRole("button", { name: "Assign to HQ" })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: /Assign back/ })).toHaveCount(0);
  expect(operator.crashes).toEqual([]);
});
