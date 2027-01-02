import { expect, test, type Browser, type Page } from "@playwright/test";
import { ageTask, finishRun, readAgain, waitForPerson, type WorkflowReading } from "../src/test/database";
import { uniquePdf } from "../src/test/samples";
import { createOrganization, newSignedInUser, uniqueOrgName } from "./helpers/auth";
import { pressEnterOn } from "./helpers/keyboard";
import { inviteRole } from "./helpers/members";

// Spec 004 T8: the queue, the task page, the decision and the settings, in a real browser.

async function newOwner(browser: Browser) {
  const owner = await newSignedInUser(browser, "decider");
  await createOrganization(owner.page, uniqueOrgName("Approvals"));
  await expect(owner.page.getByTestId("org-role")).toHaveText("Owner");
  return { ...owner, orgPath: new URL(owner.page.url()).pathname };
}

async function uploadInvoice(page: Page, orgPath: string) {
  await page.goto(`${orgPath}/invoices`);
  await page.getByLabel(/Invoice file/).setInputFiles({ name: "bill.pdf", mimeType: "application/pdf", buffer: Buffer.from(uniquePdf()) });
  await page.getByRole("button", { name: "Upload invoice" }).click();
  await expect(page.getByTestId("upload-done")).toBeVisible();
  const href = await page.getByTestId("invoice-row").first().getByRole("link").getAttribute("href");
  return href!.split("/").pop()!;
}

/** Uploads an invoice and takes it to the point where a person has to decide. */
async function waitingInvoice(page: Page, orgPath: string, reading?: WorkflowReading) {
  const invoiceId = await uploadInvoice(page, orgPath);
  return { invoiceId, taskId: await waitForPerson(invoiceId, reading) };
}

async function join(browser: Browser, owner: Page, orgPath: string, role: string) {
  const joiner = await newSignedInUser(browser, `joins-${role}`);
  await owner.goto(`${orgPath}/settings/members`);
  await owner.getByLabel("Email").fill(joiner.email);
  await inviteRole(owner).selectOption(role);
  await owner.getByRole("button", { name: "Create invitation" }).click();
  await joiner.page.goto(await owner.getByTestId("invitation-link").inputValue());
  await joiner.page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(joiner.page.getByTestId("org-role")).toBeVisible();
  return joiner;
}

test.describe("approvals", () => {
  test("an approver opens the queue and approves, with the keyboard", async ({ browser }) => {
    const owner = await newOwner(browser);
    await owner.page.getByRole("link", { name: "Approvals", exact: true }).click();
    await expect(owner.page.getByTestId("no-approvals")).toBeVisible();
    const { taskId } = await waitingInvoice(owner.page, owner.orgPath);
    await ageTask(taskId, 49);

    const { page } = await join(browser, owner.page, owner.orgPath, "approver");
    await page.getByRole("link", { name: "Approvals", exact: true }).click();
    const row = page.getByTestId("approval-row");
    await expect(row).toContainText("US$200.00");
    await expect(row).toContainText("Overdue");
    await expect(row).toContainText(owner.email);
    await row.getByRole("link", { name: "Acme Ltd" }).press("Enter");

    await expect(page).toHaveTitle("Approve an invoice, Approval Desk");
    await expect(page.getByTestId("task-reasons")).toContainText("Automatic approval is switched off");
    await expect(page.getByTestId("field-total_minor-value")).toHaveText("US$200.00");
    await expect(page.getByTestId("field-total_minor-confidence")).toHaveText("97% sure");
    await expect(page.getByRole("link", { name: "Download original" })).toHaveAttribute("href", /\/download$/);
    await expect(page.getByTestId("timeline-entry").first()).toBeVisible();

    await page.getByLabel("Reason (needed to reject)").focus();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Approve" })).toBeFocused();
    await page.keyboard.press("Enter");
    const result = page.getByTestId("decision-result");
    await expect(result).toHaveText("You approved this invoice.");
    await expect(result).toHaveAttribute("role", "status");
    await expect(result).toBeFocused();
    await expect(page.getByTestId("task-outcome")).toContainText("Approved on");
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);

    await page.getByRole("link", { name: "All approvals" }).click();
    await expect(page.getByTestId("no-approvals")).toBeVisible();
  });

  test("rejecting needs a reason, which stays as plain text", async ({ browser }) => {
    const { page, orgPath } = await newOwner(browser);
    const vendor = '<img src=x onerror="window.__pwned=1">';
    const { taskId } = await waitingInvoice(page, orgPath, { vendor });
    await page.goto(`${orgPath}/approvals`);
    await expect(page.getByTestId("approval-row").getByRole("link")).toHaveText(vendor);
    await page.goto(`${orgPath}/approvals/${taskId}`);
    await expect(page.getByTestId("field-vendor_name-value")).toHaveText(vendor);

    const reason = page.getByLabel("Reason (needed to reject)");
    await page.getByRole("button", { name: "Reject" }).click();
    await expect(page.getByTestId("decision-result")).toContainText("Write a short reason");
    await expect(reason).toBeFocused();
    // What was typed survives a refused answer.
    await reason.fill("x".repeat(501));
    await page.getByRole("button", { name: "Reject" }).click();
    await expect(page.getByTestId("decision-result")).toContainText("too long");
    await expect(reason).toHaveValue("x".repeat(501));

    await reason.fill("<script>window.__pwned=1</script> wrong amount");
    await page.getByRole("button", { name: "Reject" }).click();
    await expect(page.getByTestId("decision-result")).toHaveText("You rejected this invoice.");
    await expect(page.getByTestId("task-outcome")).toContainText("Reason: <script>window.__pwned=1</script> wrong amount");
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  });

  test("a reading that changed meanwhile is shown, and has to be decided on again", async ({ browser }) => {
    const { page, orgPath } = await newOwner(browser);
    const { invoiceId, taskId } = await waitingInvoice(page, orgPath);
    await page.goto(`${orgPath}/approvals/${taskId}`);
    await expect(page.getByTestId("field-total_minor-value")).toHaveText("US$200.00");
    // A lost connection keeps the page and promises nothing.
    await page.context().setOffline(true);
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByTestId("decision-result")).toContainText("couldn't confirm that your decision was saved");
    await page.context().setOffline(false);
    await readAgain(invoiceId, { total: 99_000 });
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByTestId("decision-result")).toContainText("This invoice changed");
    await expect(page.getByTestId("field-total_minor-value")).toHaveText("US$990.00");
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByTestId("decision-result")).toHaveText("You approved this invoice.");
    await expect(page.getByTestId("task-outcome")).toContainText("The owner who uploaded this invoice approved it.");
  });

  test("an owner corrects a misread total with the keyboard, and what was read stays visible", async ({ browser }) => {
    test.slow(); // a sign-in, an upload and six pages
    const part = (title: string, body: () => Promise<void>) => test.step(title, body, { timeout: 30_000 });
    const { page, email, orgPath } = await newOwner(browser);
    const { invoiceId, taskId } = await waitingInvoice(page, orgPath);
    const total = page.getByLabel("Total", { exact: true });
    const result = page.getByTestId("correction-result");

    await part("open the form", async () => {
      await page.goto(`${orgPath}/approvals/${taskId}`);
      // Waits until it is on screen: the page arrives hidden, and what is hidden cannot take the focus.
      await pressEnterOn(page, page.getByText("Correct these details"));
      await expect(total).toBeVisible();
    });

    await part("refuse a wrong amount", async () => {
      await expect(total).toHaveValue("200.00");
      await total.fill("2,500");
      await total.press("Enter");
      await expect(result).toContainText("Nothing was saved");
      await expect(total).toBeFocused();
      await expect(total).toHaveAccessibleDescription(/without commas/);
      await expect(total).toHaveValue("2,500"); // what was typed survives
    });

    await part("save with the keyboard", async () => {
      await total.fill("2500");
      await page.getByLabel("Tax", { exact: true }).focus();
      await page.keyboard.press("Tab");
      await expect(page.getByRole("button", { name: "Save correction" })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(result).toContainText("Correction saved");
      await expect(result).toBeFocused();
    });

    await part("both values are shown", async () => {
      await expect(page.getByTestId("field-total_minor-value")).toHaveText("US$2,500.00");
      await expect(page.getByTestId("field-total_minor-read-as")).toHaveText("Read as: US$200.00");
      await expect(page.getByTestId("corrected-by")).toContainText(`Corrected by a person (${email})`);
      await expect(page.locator('[data-event="values_corrected"]')).toContainText("Changed: Total");
    });

    await part("the invoice page tells it", async () => {
      await page.goto(`${orgPath}/invoices/${invoiceId}`);
      await expect(page.getByTestId("extraction-correction")).toContainText("Total: US$200.00 changed to US$2,500.00");
      await expect(page.getByRole("button", { name: "Ask for another reading" })).toHaveCount(0);
    });

    await part("approve", async () => {
      await page.goto(`${orgPath}/approvals/${taskId}`);
      await page.getByRole("button", { name: "Approve" }).click();
      await expect(page.getByTestId("decision-result")).toHaveText("You approved this invoice.");
      await expect(page.getByTestId("correction")).toHaveCount(0);
    });
  });

  test("a member cannot decide, an uploader can only reject, and an outsider sees nothing", async ({ browser }) => {
    test.setTimeout(90_000); // four people sign in
    const owner = await newOwner(browser);
    const admin = await join(browser, owner.page, owner.orgPath, "admin");
    const { taskId } = await waitingInvoice(admin.page, owner.orgPath);
    const taskPath = `${owner.orgPath}/approvals/${taskId}`;
    await admin.page.goto(taskPath);
    await expect(admin.page.getByTestId("approve-blocked")).toContainText("someone else has to approve it");
    await expect(admin.page.getByRole("button", { name: "Approve" })).toHaveCount(0);
    await expect(admin.page.getByRole("button", { name: "Reject" })).toBeVisible();

    const member = await join(browser, owner.page, owner.orgPath, "member");
    await expect(member.page.getByRole("link", { name: "Approvals", exact: true })).toHaveCount(0);
    for (const path of [`${owner.orgPath}/approvals`, taskPath]) {
      await member.page.goto(path);
      await expect(member.page.getByTestId("deciders-only")).toBeVisible();
      await expect(member.page.getByText("Acme Ltd")).toHaveCount(0);
    }
    await member.page.goto(`${owner.orgPath}/settings/approvals`);
    await expect(member.page.getByTestId("settings-read-only")).toContainText("48 hours");
    await expect(member.page.getByRole("button", { name: "Save settings" })).toHaveCount(0);

    const outsider = await newOwner(browser);
    for (const path of [taskPath, `${outsider.orgPath}/approvals/${taskId}`]) {
      await outsider.page.goto(path);
      await expect(outsider.page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    }
  });

  test("an owner changes the settings, and a wrong value is explained beside its field", async ({ browser }) => {
    const { page } = await newOwner(browser);
    await page.getByRole("link", { name: "Approval settings" }).click();
    await expect(page.getByLabel("Hours to decide")).toHaveValue("48");
    await page.getByLabel("Approve simple invoices automatically").check();
    await page.getByLabel("Approve automatically up to").fill("250.50");
    await page.getByLabel("Most to approve automatically in a day").fill("1000");
    await page.getByLabel("Hours to decide").fill("200");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByTestId("settings-result")).toContainText("Nothing was saved");
    await expect(page.getByLabel("Hours to decide")).toBeFocused();
    await expect(page.getByText("whole number of hours from 1 to 168")).toBeVisible();
    await expect(page.getByLabel("Approve automatically up to")).toHaveValue("250.50");

    await page.getByLabel("Hours to decide").fill("24");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByTestId("settings-result")).toHaveText("Settings saved.");
    await page.reload();
    await expect(page.getByLabel("Approve simple invoices automatically")).toBeChecked();
    await expect(page.getByLabel("Approve automatically up to")).toHaveValue("250.50");
    await expect(page.getByLabel("Most to approve automatically in a day")).toHaveValue("1000.00");
    await expect(page.getByLabel("Hours to decide")).toHaveValue("24");
  });
});

// Spec 004 T9: the timeline and the statuses on the invoice pages.
test.describe("an invoice's timeline and status", () => {
  test("waits to start, breaks down, and can never be deleted", async ({ browser }) => {
    const { page, orgPath } = await newOwner(browser);
    const invoiceId = await uploadInvoice(page, orgPath);
    const invoicePath = `${orgPath}/invoices/${invoiceId}`;
    await page.goto(invoicePath);
    await expect(page.getByTestId("invoice-details")).toContainText("Waiting to start");
    await expect(page.getByTestId("timeline-entry")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Delete invoice" })).toHaveCount(0);

    await finishRun(invoiceId, "failed");
    await page.reload();
    await expect(page.getByTestId("invoice-details")).toContainText("Needs attention");
    await expect(page.getByTestId("approval-notice")).toContainText("Something went wrong");
    await page.goto(orgPath);
    await expect(page.getByText("1 invoice needs a look")).toBeVisible();
  });

  test("an overdue invoice is highlighted for the owner only, and a member asks for another reading", async ({ browser }) => {
    test.setTimeout(60_000);
    const owner = await newOwner(browser);
    const { invoiceId, taskId } = await waitingInvoice(owner.page, owner.orgPath);
    await ageTask(taskId, 49);
    await owner.page.goto(`${owner.orgPath}/invoices`);
    await expect(owner.page.getByTestId("invoice-row")).toContainText("Overdue");
    await owner.page.goto(`${owner.orgPath}/invoices/${invoiceId}`);
    await expect(owner.page.getByTestId("approval-notice")).toHaveAttribute("data-state", "overdue");
    await owner.page.getByRole("link", { name: "Open the approval" }).click();
    await expect(owner.page).toHaveURL(new RegExp(`/approvals/${taskId}$`));
    // The page left behind stays in the document, hidden, with its own timeline.
    await expect(owner.page.getByTestId("timeline").filter({ visible: true })).toBeVisible();

    const { page, email } = await join(browser, owner.page, owner.orgPath, "member");
    await page.goto(`${owner.orgPath}/invoices`);
    await expect(page.getByTestId("invoice-row")).toContainText("Waiting for approval");
    await page.goto(`${owner.orgPath}/invoices/${invoiceId}`);
    await expect(page.getByTestId("approval-notice")).toHaveCount(0);
    await page.getByRole("button", { name: "Ask for another reading" }).press("Enter");
    const answer = page.getByTestId("reading-request-result");
    await expect(answer).toContainText("Another reading was asked for");
    await expect(page.locator('[data-event="reextraction_requested"]')).toContainText(email);
    await page.getByRole("button", { name: "Ask for another reading" }).click();
    await expect(answer).toContainText("already asked for");

    // Decided while the member's page is open: the refusal can still be read once the button is gone.
    await owner.page.goto(`${owner.orgPath}/approvals/${taskId}`);
    await owner.page.getByRole("button", { name: "Approve" }).click();
    await expect(owner.page.getByTestId("decision-result")).toHaveText("You approved this invoice.");
    await page.getByRole("button", { name: "Ask for another reading" }).click();
    await expect(answer).toContainText("not waiting for a decision any more");
    await expect(answer).toBeFocused();
    await expect(page.getByRole("button", { name: "Ask for another reading" })).toHaveCount(0);
  });

  test("the timeline names who decided, and shows no text from the invoice", async ({ browser }) => {
    const { page, email, orgPath } = await newOwner(browser);
    const vendor = "<b>Hostile Vendor</b>";
    const { invoiceId, taskId } = await waitingInvoice(page, orgPath, { vendor });
    await page.goto(`${orgPath}/approvals/${taskId}`);
    await page.getByLabel("Reason (needed to reject)").fill("<i>Looks fine</i>");
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByTestId("decision-result")).toHaveText("You approved this invoice.");
    await finishRun(invoiceId, "approved");

    await page.goto(`${orgPath}/invoices/${invoiceId}`);
    await expect(page.getByTestId("invoice-details")).toContainText("Approved");
    const decision = page.locator('[data-event="decision_made"]');
    await expect(decision).toContainText(email);
    await expect(decision).toContainText(/\d{4}, \d{2}:\d{2} UTC/);
    await expect(decision).toContainText("<i>Looks fine</i>");
    await expect(page.locator('[data-event="rules_decided"]')).toContainText("Automatic approval is switched off");
    await expect(page.getByTestId("timeline")).not.toContainText("Hostile Vendor");
    await expect(page.getByTestId("timeline-entry").last()).toHaveAttribute("data-event", "run_finished");
    await expect(page.getByRole("button", { name: "Ask for another reading" })).toHaveCount(0);
  });
});
