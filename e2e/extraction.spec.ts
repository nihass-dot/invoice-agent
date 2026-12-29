import { expect, test, type Page } from "@playwright/test";
import { uniquePdf } from "../src/test/samples";
import { createOrganization, newSignedInUser, uniqueOrgName } from "./helpers/auth";

/**
 * A real, readable PDF, with a comment line that steers the fake provider (`% fake:<mode>`). The agent really opens
 * the file, so these cannot be the random-byte fakes the upload tests use.
 */
function readablePdf(name: string, mode?: "hostile" | "negative" | "unavailable" | "quota") {
  const base = Buffer.from(uniquePdf());
  const buffer = mode ? Buffer.concat([base, Buffer.from(`\n% fake:${mode}\n`)]) : base;
  return { name, mimeType: "application/pdf", buffer };
}

async function ownerWithInvoice(browser: Parameters<typeof newSignedInUser>[0], file: ReturnType<typeof readablePdf>) {
  const owner = await newSignedInUser(browser, "reader");
  await createOrganization(owner.page, uniqueOrgName("Reading"));
  await expect(owner.page.getByTestId("org-role")).toHaveText("Owner");
  await owner.page.getByRole("link", { name: "Invoices" }).click();
  await owner.page.getByLabel(/Invoice file/).setInputFiles(file);
  await owner.page.getByRole("button", { name: "Upload invoice" }).click();
  await expect(owner.page.getByTestId("upload-done")).toBeVisible();
  await owner.page.getByTestId("invoice-row").getByRole("link").click();
  await expect(owner.page.getByTestId("invoice-name")).toHaveText(file.name);
  return { ...owner, detailPath: new URL(owner.page.url()).pathname };
}

async function read(page: Page) {
  await page.getByTestId("extract-button").click();
}

test.describe("invoice extraction panel", () => {
  test("reading an invoice shows the fields, confidence, provenance and a history row", async ({ browser }) => {
    const owner = await ownerWithInvoice(browser, readablePdf("supplier.pdf"));
    const page = owner.page;
    await expect(page.getByTestId("extraction-empty")).toBeVisible();
    await expect(page.getByTestId("extraction-count")).toContainText("0 of 3");

    await read(page);
    // Announced to screen readers: the message lives in the form's status region.
    await expect(page.getByRole("form", { name: "Read this invoice" }).getByRole("status")).toContainText("The invoice was read");
    await expect(page.getByTestId("extraction-result")).toBeVisible();

    await expect(page.getByTestId("field-vendor_name-value")).toHaveText("Fake Vendor Ltd");
    await expect(page.getByTestId("field-vendor_name-confidence")).toHaveText("90% sure");
    await expect(page.getByTestId("field-invoice_number-value")).toHaveText(/^FAKE-[0-9A-F]{8}$/);
    await expect(page.getByTestId("field-invoice_date-value")).toHaveText("1 Dec 2026");
    await expect(page.getByTestId("field-due_date-value")).toHaveText("31 Dec 2026");
    await expect(page.getByTestId("field-currency-value")).toHaveText("EUR");
    await expect(page.getByTestId("field-total_minor-value")).toHaveText("€1,234.56");
    await expect(page.getByTestId("field-tax_minor-value")).toHaveText("€197.06");
    await expect(page.getByTestId("extraction-overall")).toContainText("90%");
    await expect(page.getByTestId("extraction-provenance")).toContainText("fake-model");
    await expect(page.getByTestId("extraction-provenance")).toContainText("extract_invoice.v1");
    await expect(page.getByTestId("extraction-problems")).toHaveCount(0);
    await expect(page.getByTestId("extraction-count")).toContainText("1 of 3");
    // Keyboard focus is still on the button after the run (a disabled button would have dropped it to the page body).
    await expect(page.getByTestId("extract-button")).toBeFocused();

    // The reading is stored: it is still there after a reload, with one finished row in the history.
    await page.reload();
    await expect(page.getByTestId("field-vendor_name-value")).toHaveText("Fake Vendor Ltd");
    await expect(page.getByTestId("extraction-run")).toHaveCount(1);
    await expect(page.getByTestId("extraction-run-status")).toHaveText("Read");
    await expect(page.getByTestId("extract-button")).toHaveText("Read again");

    // The invoice's own status and the list say so too, not only the dashboard.
    await expect(page.getByTestId("invoice-details")).toContainText("StatusRead");
    const invoiceUrl = page.url();
    await page.getByRole("link", { name: "All invoices" }).click();
    await expect(page.getByTestId("invoice-row").getByText("Read", { exact: true })).toBeVisible();
    await page.goto(invoiceUrl);

    // A second reading is a second row, newest first.
    await read(page);
    await expect(page.getByTestId("extraction-run")).toHaveCount(2);
    await expect(page.getByTestId("extraction-count")).toContainText("2 of 3");
  });

  test("a reading with something wrong asks for review and says what, in plain words", async ({ browser }) => {
    const owner = await ownerWithInvoice(browser, readablePdf("credit.pdf", "negative"));
    await read(owner.page);
    await expect(owner.page.getByTestId("extract-status")).toContainText("some details look wrong");
    await expect(owner.page.getByTestId("extraction-problems")).toContainText("The total is negative");
    await expect(owner.page.getByTestId("field-total_minor-value")).toHaveText("-€5.00");
    await expect(owner.page.getByTestId("extraction-run-status")).toHaveText("Needs review");
  });

  test("a hostile vendor name is shown as text and never runs", async ({ browser }) => {
    const owner = await ownerWithInvoice(browser, readablePdf("hostile.pdf", "hostile"));
    const page = owner.page;
    await read(page);
    const vendor = page.getByTestId("field-vendor_name-value");
    await expect(vendor).toContainText("<script>window.__pwned = 1</script>");
    await expect(vendor).toContainText('"Evil" \'Co\'');
    // No element was created from the text, and nothing it contained ran.
    await expect(page.getByTestId("extraction-panel").locator("img, script")).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
    await page.reload();
    await expect(page.getByTestId("extraction-panel").locator("img, script")).toHaveCount(0);
    await expect(page.getByTestId("field-vendor_name-value")).toContainText("onerror=alert(1)");
  });

  test("when the reading service cannot answer, the person is told in plain words and nothing is counted", async ({
    browser,
  }) => {
    const owner = await ownerWithInvoice(browser, readablePdf("down.pdf", "unavailable"));
    await read(owner.page);
    await expect(owner.page.getByRole("alert").filter({ hasText: "not available right now" })).toBeVisible();
    await expect(owner.page.getByTestId("extract-error")).toContainText("did not use up one of your three tries");
    // The failed run is in the history with the same words, and the page raw error text never appears.
    await expect(owner.page.getByTestId("extraction-run-status")).toHaveText("Failed");
    await expect(owner.page.getByTestId("extraction-run-message")).toContainText("not available right now");
    await expect(owner.page.getByTestId("extraction-count")).toContainText("0 of 3");
    await expect(owner.page.getByText("provider_unavailable")).toHaveCount(0);
    // They can try again.
    await expect(owner.page.getByTestId("extract-button")).toBeEnabled();
  });

  test("someone outside the organization sees the same not-found page and no panel", async ({ browser }) => {
    const owner = await ownerWithInvoice(browser, readablePdf("private.pdf"));
    await read(owner.page);
    await expect(owner.page.getByTestId("extraction-result")).toBeVisible();

    const outsider = await newSignedInUser(browser, "outsider");
    await createOrganization(outsider.page, uniqueOrgName("Other"));
    await expect(outsider.page.getByTestId("org-role")).toHaveText("Owner");
    await outsider.page.goto(owner.detailPath);
    await expect(outsider.page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(outsider.page.getByTestId("extraction-panel")).toHaveCount(0);
    await expect(outsider.page.getByText("Fake Vendor Ltd")).toHaveCount(0);
  });
});
