import { expect, test, type Browser, type Page } from "@playwright/test";
import { holdQueue, releaseQueue } from "../src/test/database";
import { uniquePdf } from "../src/test/samples";
import { createOrganization, newSignedInUser, uniqueOrgName } from "./helpers/auth";
import { startEngine, type Engine } from "./helpers/engine";

// Spec 004 T10: an upload is read, routed and decided with no button press, through the real bridge, Temporal and agent
// service (with its fake provider). The first test starts the engine itself: until then it is down.

test.describe.configure({ timeout: 150_000 });

let engine: Promise<Engine> | undefined;
const engineRuns = () => (engine ??= startEngine());

test.beforeAll(async () => {
  await holdQueue();
});
test.afterAll(async () => {
  test.setTimeout(60_000); // stopping both programs can take 15 seconds each
  await (await engine?.catch(() => undefined))?.stop();
  await releaseQueue();
});

/** A real PDF, with a comment line that steers the fake provider (`% fake:<mode>`). */
function readablePdf(name: string, mode?: "hostile" | "negative" | "unavailable") {
  const base = Buffer.from(uniquePdf());
  return { name, mimeType: "application/pdf", buffer: mode ? Buffer.concat([base, Buffer.from(`\n% fake:${mode}\n`)]) : base };
}

async function newOwner(browser: Browser) {
  const owner = await newSignedInUser(browser, "reader");
  await createOrganization(owner.page, uniqueOrgName("Workflow"));
  await expect(owner.page.getByTestId("org-role")).toHaveText("Owner");
  return { ...owner, orgPath: new URL(owner.page.url()).pathname };
}

/** Uploads a file and opens the invoice. Returns its path. */
async function upload(page: Page, orgPath: string, file = readablePdf("supplier.pdf")) {
  await page.goto(`${orgPath}/invoices`);
  await page.getByLabel(/Invoice file/).setInputFiles(file);
  await page.getByRole("button", { name: "Upload invoice" }).click();
  await expect(page.getByTestId("upload-done")).toBeVisible();
  const path = (await page.getByTestId("invoice-row").first().getByRole("link").getAttribute("href"))!;
  await page.goto(path);
  await expect(page.getByTestId("invoice-name")).toHaveText(file.name);
  return path;
}

/** Only looks: reloading the page is all a person does. */
async function reaches(page: Page, testId: string, text: string) {
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId(testId)).toContainText(text, { timeout: 3_000 });
  }).toPass({ timeout: 75_000 });
}
const status = (page: Page, label: string) => reaches(page, "invoice-details", `Status${label}`);

test("an upload while the engine is down waits, then is read, routed and decided by itself", async ({ browser }) => {
  const { page, orgPath } = await newOwner(browser);
  const path = await upload(page, orgPath);
  await expect(page.getByTestId("invoice-details")).toContainText("Waiting to start");
  await expect(page.getByTestId("extraction-empty")).toContainText("Reading starts by itself");
  await expect(page.getByTestId("timeline-entry")).toHaveCount(1);

  await engineRuns();
  await status(page, "Waiting for approval");
  await expect(page.locator('[data-event="run_queued"]')).toHaveCount(1);
  await expect(page.locator('[data-event="run_started"]')).toHaveCount(1);
  await expect(page.getByTestId("extraction-run")).toHaveCount(1);
  await expect(page.getByTestId("extraction-count")).toContainText("1 of 3");
  await expect(page.getByTestId("field-vendor_name-value")).toHaveText("Fake Vendor Ltd");
  await expect(page.getByTestId("field-vendor_name-confidence")).toHaveText("90% sure");
  await expect(page.getByTestId("field-invoice_number-value")).toHaveText(/^FAKE-[0-9A-F]{8}$/);
  await expect(page.getByTestId("field-invoice_date-value")).toHaveText("1 Dec 2026");
  await expect(page.getByTestId("field-due_date-value")).toHaveText("31 Dec 2026");
  await expect(page.getByTestId("field-total_minor-value")).toHaveText("€1,234.56");
  await expect(page.getByTestId("field-tax_minor-value")).toHaveText("€197.06");
  await expect(page.getByTestId("extraction-overall")).toContainText("90%");
  await expect(page.getByTestId("extraction-provenance")).toContainText("fake-model");
  await expect(page.getByTestId("extraction-provenance")).toContainText("extract_invoice.v1");
  await expect(page.getByTestId("extraction-problems")).toHaveCount(0);

  await page.getByRole("link", { name: "Open the approval" }).click();
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByTestId("decision-result")).toHaveText("You approved this invoice.");
  await page.goto(path);
  await status(page, "Approved");
  await expect(page.locator('[data-event="ledger_post"]')).toHaveCount(1);
  await expect(page.getByTestId("timeline-entry").last()).toHaveAttribute("data-event", "run_finished");
});

test("a small, clear invoice is approved with nobody involved, and says so", async ({ browser }) => {
  await engineRuns();
  const { page, orgPath } = await newOwner(browser);
  await page.goto(`${orgPath}/settings/approvals`);
  await page.getByLabel("Approve simple invoices automatically").check();
  await page.getByLabel("Approve automatically up to").fill("1234.56");
  await page.getByLabel("Most to approve automatically in a day").fill("100000");
  await page.getByLabel("Currency").fill("EUR");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByTestId("settings-result")).toHaveText("Settings saved.");

  await upload(page, orgPath);
  await status(page, "Approved automatically");
  await expect(page.locator('[data-event="task_created"]')).toHaveCount(0);
  await expect(page.locator('[data-event="ledger_post"]')).toHaveCount(1);
});

test("a reading with something wrong goes to a person and says what, in plain words", async ({ browser }) => {
  await engineRuns();
  const { page, orgPath } = await newOwner(browser);
  await upload(page, orgPath, readablePdf("credit.pdf", "negative"));
  await status(page, "Waiting for approval");
  await expect(page.getByTestId("extraction-problems")).toContainText("The total is negative");
  await expect(page.getByTestId("field-total_minor-value")).toHaveText("-€5.00");
  await expect(page.getByTestId("extraction-run-status")).toHaveText("Needs review");
});

test("a hostile vendor name is shown as text and never runs", async ({ browser }) => {
  await engineRuns();
  const { page, orgPath } = await newOwner(browser);
  await upload(page, orgPath, readablePdf("hostile.pdf", "hostile"));
  await status(page, "Waiting for approval");
  const vendor = page.getByTestId("field-vendor_name-value");
  await expect(vendor).toContainText("<script>window.__pwned = 1</script>");
  await expect(vendor).toContainText("onerror=alert(1)");
  await expect(vendor).toContainText('"Evil" \'Co\'');
  await expect(page.getByTestId("extraction-panel").locator("img, script")).toHaveCount(0);
  await expect(page.getByTestId("timeline")).not.toContainText("Evil");
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
});

test("when the reading service cannot answer, a person is asked and nothing is counted", async ({ browser }) => {
  await engineRuns();
  const { page, orgPath } = await newOwner(browser);
  await upload(page, orgPath, readablePdf("down.pdf", "unavailable"));
  await status(page, "Waiting for approval");
  await expect(page.getByTestId("extraction-run-status").first()).toHaveText("Failed");
  await expect(page.getByTestId("extraction-run-message").first()).toContainText("not available right now");
  await expect(page.getByTestId("extraction-count")).toContainText("0 of 3");
  await expect(page.getByText("provider_unavailable")).toHaveCount(0);
});

test("another reading arrives when it is asked for, and an outsider sees none of it", async ({ browser }) => {
  await engineRuns();
  const { page, orgPath } = await newOwner(browser);
  const path = await upload(page, orgPath);
  await status(page, "Waiting for approval");
  await page.getByRole("button", { name: "Ask for another reading" }).click();
  await expect(page.getByTestId("reading-request-result")).toContainText("Another reading was asked for");
  await reaches(page, "extraction-count", "2 of 3");
  await status(page, "Waiting for approval");

  const outsider = await newOwner(browser);
  await outsider.page.goto(path);
  await expect(outsider.page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(outsider.page.getByTestId("extraction-panel")).toHaveCount(0);
  await expect(outsider.page.getByText("Fake Vendor Ltd")).toHaveCount(0);
});
