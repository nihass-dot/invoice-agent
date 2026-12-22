import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { createOrganization, newSignedInUser, uniqueOrgName } from "./helpers/auth";

/** A file with unique content that starts like a PDF, so its hash is never a duplicate. */
function pdf(name: string, size = 400) {
  const buffer = Buffer.from(randomBytes(size));
  buffer.write("%PDF-1.7\n", 0, "latin1");
  return { name, mimeType: "application/pdf", buffer };
}

async function ownerWithOrg(browser: Parameters<typeof newSignedInUser>[0]) {
  const owner = await newSignedInUser(browser, "invoicer");
  await createOrganization(owner.page, uniqueOrgName("Billing"));
  await expect(owner.page.getByTestId("org-role")).toHaveText("owner");
  await owner.page.getByRole("link", { name: "Invoices" }).click();
  await expect(owner.page.getByRole("heading", { name: "Invoices", level: 1 })).toBeVisible();
  return owner;
}

/** Chooses a file and submits, waiting for the server action's response. */
async function upload(page: Page, file: { name: string; mimeType: string; buffer: Buffer }) {
  await page.getByLabel(/Invoice file/).setInputFiles(file);
  const done = page.waitForResponse((response) => response.request().method() === "POST");
  await page.getByRole("button", { name: "Upload invoice" }).click();
  await done;
}

test.describe("invoices", () => {
  test("an empty organization says so, and an uploaded PDF appears in the list and opens", async ({ browser }) => {
    const owner = await ownerWithOrg(browser);
    await expect(owner.page.getByTestId("no-invoices")).toBeVisible();

    await upload(owner.page, pdf("March supplier.pdf"));
    await expect(owner.page.getByTestId("upload-done")).toBeVisible();

    const row = owner.page.getByTestId("invoice-row").filter({ hasText: "March supplier.pdf" });
    await expect(row).toBeVisible();
    await expect(row).toContainText("PDF");
    await expect(row).toContainText(owner.email);
    await expect(row).toContainText("uploaded");

    // A reload shows the same row: it came from the database.
    await owner.page.reload();
    await expect(owner.page.getByTestId("invoice-row")).toHaveCount(1);

    await row.getByRole("link", { name: "March supplier.pdf" }).click();
    await expect(owner.page.getByTestId("invoice-name")).toHaveText("March supplier.pdf");
    await expect(owner.page.getByTestId("invoice-details")).toContainText("SHA-256");
  });

  test("a text file renamed to .pdf is refused with a message and nothing is listed", async ({ browser }) => {
    const owner = await ownerWithOrg(browser);
    await upload(owner.page, {
      name: "invoice.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("MZ this is really not a PDF"),
    });
    await expect(owner.page.getByTestId("upload-error")).toContainText("PDF, PNG and JPEG");
    await expect(owner.page.getByTestId("no-invoices")).toBeVisible();
  });

  test("the same file twice is refused with who and when, and the link works", async ({ browser }) => {
    const owner = await ownerWithOrg(browser);
    const file = pdf("original.pdf");
    await upload(owner.page, file);
    await expect(owner.page.getByTestId("upload-done")).toBeVisible();

    await upload(owner.page, { ...file, name: "renamed copy.pdf" });
    const duplicate = owner.page.getByTestId("upload-duplicate");
    await expect(duplicate).toContainText(`already uploaded by ${owner.email}`);
    await expect(owner.page.getByTestId("invoice-row")).toHaveCount(1);

    await duplicate.getByRole("link", { name: "View the existing invoice" }).click();
    await expect(owner.page.getByTestId("invoice-name")).toHaveText("original.pdf");
  });

  test("a file name containing HTML is shown as text, never as markup", async ({ browser }) => {
    const owner = await ownerWithOrg(browser);
    // (Browsers percent-encode quotes in uploaded file names, so the payload has none.)
    const hostile = "<img src=x onerror=window.__pwned=1>.pdf";
    await upload(owner.page, pdf(hostile));
    const row = owner.page.getByTestId("invoice-row");
    await expect(row).toContainText(hostile);
    await expect(row.locator("img")).toHaveCount(0);
    expect(await owner.page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  });

  test("a file of nearly 4 MB goes through the server action, and one over 4 MB is stopped in the browser", async ({
    browser,
  }) => {
    const owner = await ownerWithOrg(browser);
    await upload(owner.page, pdf("big.pdf", 4 * 1024 * 1024));
    await expect(owner.page.getByTestId("upload-done")).toBeVisible();
    await expect(owner.page.getByTestId("invoice-row")).toContainText("4.0 MB");

    await owner.page.getByLabel(/Invoice file/).setInputFiles(pdf("too-big.pdf", 4 * 1024 * 1024 + 1));
    await expect(owner.page.getByTestId("upload-error")).toContainText("larger than 4 MB");
    await expect(owner.page.getByRole("button", { name: "Upload invoice" })).toBeDisabled();
  });

  test("a dropped connection during upload shows a plain message, and the form still works afterwards", async ({
    browser,
  }) => {
    const owner = await ownerWithOrg(browser);
    // Cut every server action call (they are POSTs carrying a next-action header), as a network failure would.
    const cut = (route: import("@playwright/test").Route) =>
      route.request().method() === "POST" && route.request().headers()["next-action"] ? route.abort() : route.continue();
    await owner.page.route("**/*", cut);

    await owner.page.getByLabel(/Invoice file/).setInputFiles(pdf("lost.pdf"));
    await owner.page.getByRole("button", { name: "Upload invoice" }).click();
    await expect(owner.page.getByTestId("upload-error")).toContainText("did not complete");
    await expect(owner.page.getByTestId("upload-error")).toContainText("Check the invoice list");

    await owner.page.unroute("**/*", cut);
    await upload(owner.page, pdf("found.pdf"));
    await expect(owner.page.getByTestId("upload-done")).toBeVisible();
    await expect(owner.page.getByTestId("invoice-row")).toHaveCount(1);
  });

  test("30 invoices are shown 25 per page, with next and previous", async ({ browser }) => {
    test.setTimeout(180_000);
    const owner = await ownerWithOrg(browser);
    for (let i = 1; i <= 30; i++) {
      await upload(owner.page, pdf(`bulk-${String(i).padStart(2, "0")}.pdf`, 120));
      await expect(owner.page.getByTestId("upload-done")).toBeVisible();
      // Wait for the list to refresh before the next upload, so the status message is the new one.
      await expect(owner.page.getByRole("heading", { name: new RegExp(`All invoices \\(${i}\\)`) })).toBeVisible();
    }

    await expect(owner.page.getByTestId("invoice-row")).toHaveCount(25);
    await expect(owner.page.getByTestId("page-position")).toHaveText("Page 1 of 2");
    await expect(owner.page.getByTestId("invoice-row").first()).toContainText("bulk-30.pdf"); // newest first
    await expect(owner.page.getByRole("link", { name: "Previous" })).toHaveCount(0);

    await owner.page.getByRole("link", { name: "Next" }).click();
    await expect(owner.page).toHaveURL(/page=2$/);
    await expect(owner.page.getByTestId("invoice-row")).toHaveCount(5);
    await expect(owner.page.getByTestId("page-position")).toHaveText("Page 2 of 2");
    await expect(owner.page.getByRole("link", { name: "Next" })).toHaveCount(0);

    await owner.page.getByRole("link", { name: "Previous" }).click();
    await expect(owner.page.getByTestId("invoice-row")).toHaveCount(25);

    // A page far past the end shows the last page with the real total; a junk page number shows page 1.
    await owner.page.goto(`${new URL(owner.page.url()).pathname}?page=99`);
    await expect(owner.page).toHaveURL(/page=2$/);
    await expect(owner.page.getByTestId("page-position")).toHaveText("Page 2 of 2");
    await expect(owner.page.getByRole("heading", { name: "All invoices (30)" })).toBeVisible();
    await expect(owner.page.getByTestId("invoice-row")).toHaveCount(5);
    await owner.page.goto(`${new URL(owner.page.url()).pathname}?page=abc`);
    await expect(owner.page.getByTestId("invoice-row")).toHaveCount(25);
  });

  test("another organization's invoice id shows the same not-found page, and its members see only their own", async ({
    browser,
  }) => {
    const owner = await ownerWithOrg(browser);
    await upload(owner.page, pdf("private.pdf"));
    await owner.page.getByTestId("invoice-row").getByRole("link").click();
    const invoicePath = new URL(owner.page.url()).pathname;
    const invoiceId = invoicePath.split("/").pop()!;

    const other = await ownerWithOrg(browser);
    await expect(other.page.getByTestId("no-invoices")).toBeVisible();
    const otherSlugPath = new URL(other.page.url()).pathname.replace(/\/invoices$/, "");
    await other.page.goto(`${otherSlugPath}/invoices/${invoiceId}`);
    await expect(other.page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await other.page.goto(invoicePath);
    await expect(other.page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  });
});
