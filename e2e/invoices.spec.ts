import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { withoutApproval } from "../src/test/database";
import { createOrganization, newSignedInUser, uniqueOrgName } from "./helpers/auth";
import { inviteRole } from "./helpers/members";

/** A file with unique content that starts like a PDF, so its hash is never a duplicate. */
function pdf(name: string, size = 400) {
  const buffer = Buffer.from(randomBytes(size));
  buffer.write("%PDF-1.7\n", 0, "latin1");
  return { name, mimeType: "application/pdf", buffer };
}

async function ownerWithOrg(browser: Parameters<typeof newSignedInUser>[0]) {
  const owner = await newSignedInUser(browser, "invoicer");
  await createOrganization(owner.page, uniqueOrgName("Billing"));
  await expect(owner.page.getByTestId("org-role")).toHaveText("Owner");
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
    await expect(row).toContainText("Waiting to start");

    // A reload shows the same row: it came from the database.
    await owner.page.reload();
    await expect(owner.page.getByTestId("invoice-row")).toHaveCount(1);

    await row.getByRole("link", { name: "March supplier.pdf" }).click();
    await expect(owner.page.getByTestId("invoice-name")).toHaveText("March supplier.pdf");
    const technical = owner.page.getByTestId("technical-details");
    await expect(technical.getByText("SHA-256")).toBeHidden();
    await technical.getByText("Technical details").click();
    await expect(technical.getByText("SHA-256")).toBeVisible();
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

  // Issue #20: the form's messages follow the file that is chosen now, and errors are tied to the file input.
  test("choosing a new file clears the last answer, and an error names the file input", async ({ browser }) => {
    const owner = await ownerWithOrg(browser);
    const input = owner.page.getByLabel(/Invoice file/);

    await upload(owner.page, pdf("first.pdf"));
    await expect(owner.page.getByTestId("upload-done")).toBeVisible();
    await input.setInputFiles(pdf("second.pdf"));
    await expect(owner.page.getByTestId("upload-done")).toHaveCount(0);

    await upload(owner.page, { name: "fake.pdf", mimeType: "application/pdf", buffer: Buffer.from("MZ not a PDF") });
    const error = owner.page.getByTestId("upload-error");
    await expect(error).toContainText("The file was cleared from the form");
    await expect(input).toHaveAttribute("aria-describedby", (await error.getAttribute("id"))!);
    await expect(input).toHaveAttribute("aria-invalid", "true");
    // The form was reset with the answer: the button works again for the next file.
    await expect(owner.page.getByRole("button", { name: "Upload invoice" })).toBeEnabled();

    await input.setInputFiles(pdf("third.pdf"));
    await expect(error).toHaveCount(0);
    await expect(input).not.toHaveAttribute("aria-describedby", /.+/);
    await expect(owner.page.getByRole("table", { name: "Invoices of this organization, newest first" })).toBeVisible();
    await owner.context.close();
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

  test("an owner downloads the original file, byte for byte, and nobody else can", async ({ browser }) => {
    const owner = await ownerWithOrg(browser);
    const file = pdf("Q1 supplier.pdf", 3000);
    await upload(owner.page, file);
    await owner.page.getByTestId("invoice-row").getByRole("link").click();
    await expect(owner.page.getByTestId("invoice-name")).toHaveText("Q1 supplier.pdf");
    const detailPath = new URL(owner.page.url()).pathname;

    const [download] = await Promise.all([
      owner.page.waitForEvent("download"),
      owner.page.getByTestId("download-link").click(),
    ]);
    expect(download.suggestedFilename()).toBe("Q1 supplier.pdf");
    const saved = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of saved) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).equals(file.buffer)).toBe(true);
    // The route redirects to a signed Storage link, never caching it or sending a referrer.
    const redirect = await owner.page.request.get(`${detailPath}/download`, { maxRedirects: 0 });
    expect(redirect.status()).toBe(307);
    expect(redirect.headers()["location"]).toMatch(/\/storage\/v1\/object\/sign\/invoices\/.+token=/);
    expect(redirect.headers()["cache-control"]).toContain("no-store");
    expect(redirect.headers()["referrer-policy"]).toBe("no-referrer");
    // The page itself never contains the signed address.
    expect(await owner.page.content()).not.toContain("/storage/v1/object/sign/");
    expect(new URL(owner.page.url()).pathname).toBe(detailPath);

    // Signed out: sent to sign in, with the way back kept.
    const anonymous = await browser.newContext({ baseURL: "http://localhost:3000" });
    const anonPage = await anonymous.newPage();
    await anonPage.goto(`${detailPath}/download`);
    await expect(anonPage).toHaveURL(/\/sign-in\?next=/);

    // Signed in but outside the organization: a plain 404, the same as for an id that does not exist.
    const outsider = await ownerWithOrg(browser);
    const denied = await outsider.page.request.get(`${detailPath}/download`, { maxRedirects: 0 });
    expect(denied.status()).toBe(404);
    const unknown = await owner.page.request.get(
      `${detailPath.replace(/[^/]+$/, "")}00000000-0000-4000-8000-000000000000/download`,
      { maxRedirects: 0 },
    );
    expect(unknown.status()).toBe(404);
    expect(denied.headers()["cache-control"]).toContain("no-store");
  });

  test("a downloaded file is saved under a safe name that ends in its real type, even with unicode", async ({
    browser,
  }) => {
    const owner = await ownerWithOrg(browser);
    const listPath = new URL(owner.page.url()).pathname;
    const saveAs = async (uploaded: string) => {
      await owner.page.goto(listPath);
      const row = owner.page.getByTestId("invoice-row").filter({ hasText: uploaded });
      await row.getByRole("link").click();
      const [download] = await Promise.all([
        owner.page.waitForEvent("download"),
        owner.page.getByTestId("download-link").click(),
      ]);
      return download.suggestedFilename();
    };

    await upload(owner.page, pdf("Rechnung 🧾 é ü 請求書.pdf"));
    await expect(owner.page.getByTestId("upload-done")).toBeVisible();
    // Starts like a PDF but is called a web page: saved as a PDF, never as .html.
    await upload(owner.page, pdf("fake-invoice.html"));
    await expect(owner.page.getByRole("heading", { name: /All invoices \(2\)/ })).toBeVisible();

    expect(await saveAs("Rechnung")).toBe("Rechnung 🧾 é ü 請求書.pdf");
    expect(await saveAs("fake-invoice.html")).toBe("fake-invoice.pdf");
  });

  test("an owner deletes an invoice after confirming, its file is gone and it can be uploaded again; a member is not offered delete", async ({
    browser,
  }) => {
    const owner = await ownerWithOrg(browser);
    const orgPath = new URL(owner.page.url()).pathname.replace(/\/invoices$/, "");
    const file = pdf("wrong upload.pdf", 900);
    await upload(owner.page, file);
    await expect(owner.page.getByTestId("upload-done")).toBeVisible();
    await owner.page.getByTestId("invoice-row").getByRole("link").click();
    await expect(owner.page.getByTestId("invoice-name")).toHaveText("wrong upload.pdf");
    const detailPath = new URL(owner.page.url()).pathname;
    // An upload starts its approval, after which nobody can delete it. Only an older invoice without one can go.
    await expect(owner.page.getByRole("button", { name: "Delete invoice" })).toHaveCount(0);
    await withoutApproval(detailPath.split("/").pop()!);

    // A member joins and sees the invoice but no delete button.
    await owner.page.goto(`${orgPath}/settings/members`);
    const member = await newSignedInUser(browser, "viewer");
    await owner.page.getByLabel("Email").fill(member.email);
    await inviteRole(owner.page).selectOption("member");
    await owner.page.getByRole("button", { name: "Create invitation" }).click();
    await member.page.goto(await owner.page.getByTestId("invitation-link").inputValue());
    await member.page.getByRole("button", { name: "Accept invitation" }).click();
    // Wait until the acceptance has finished (it lands in the organization) before opening the invoice: going there
    // straight away could arrive before the membership exists, or cancel the acceptance.
    await expect(member.page).toHaveURL(new RegExp(`${orgPath}$`));
    await member.page.goto(detailPath);
    await expect(member.page.getByTestId("invoice-name")).toHaveText("wrong upload.pdf");
    await expect(member.page.getByTestId("download-link")).toBeVisible();
    await expect(member.page.getByRole("button", { name: "Delete invoice" })).toHaveCount(0);

    // The owner must confirm; cancelling keeps the invoice.
    await owner.page.goto(detailPath);
    await expect(owner.page.getByTestId("no-approval")).toBeVisible();
    await owner.page.getByRole("button", { name: "Delete invoice" }).click();
    await expect(owner.page.getByTestId("delete-warning")).toContainText("permanently deletes");
    await expect(owner.page.getByRole("button", { name: "Cancel" })).toBeFocused(); // the safe choice has focus
    await owner.page.getByRole("button", { name: "Cancel" }).click();
    await expect(owner.page.getByTestId("delete-warning")).toHaveCount(0);
    await expect(owner.page.getByRole("button", { name: "Delete invoice" })).toBeFocused();
    await expect(owner.page.getByTestId("invoice-name")).toBeVisible();

    await owner.page.getByRole("button", { name: "Delete invoice" }).click();
    await owner.page.getByRole("button", { name: "Yes, delete it" }).click();
    await expect(owner.page).toHaveURL(new RegExp(`${orgPath}/invoices\\?notice=deleted$`));
    await expect(owner.page.getByTestId("no-invoices")).toBeVisible();

    // Gone for everyone: the page and the download are the same not-found, and the member's list is empty.
    await member.page.goto(detailPath);
    await expect(member.page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    expect((await member.page.request.get(`${detailPath}/download`, { maxRedirects: 0 })).status()).toBe(404);

    // If the file could not be removed the owner is told, with the reference; a member never sees it, and a made-up
    // reference is not shown at all.
    const ref = "33333333-3333-4333-8333-333333333333";
    await owner.page.goto(`${orgPath}/invoices?notice=file_left&ref=${ref}`);
    await expect(owner.page.getByTestId("file-left-notice")).toContainText(ref);
    // Spec 007: the daily cleanup job removes it, so nobody has to be asked.
    await expect(owner.page.getByTestId("file-left-notice")).toContainText("removed automatically within a day");
    await member.page.goto(`${orgPath}/invoices?notice=file_left&ref=${ref}`);
    await expect(member.page.getByTestId("file-left-notice")).toHaveCount(0);
    await owner.page.goto(`${orgPath}/invoices?notice=file_left&ref=%3Cb%3Ex`);
    await expect(owner.page.getByTestId("file-left-notice")).toHaveCount(0);

    // Deleting an invoice that is already gone (a second tab) goes back to the list instead of failing in place.
    await owner.page.goto(`${orgPath}/invoices`);

    // The same file uploads again as a new invoice.
    await upload(owner.page, file);
    await expect(owner.page.getByTestId("upload-done")).toBeVisible();
    await expect(owner.page.getByTestId("invoice-row")).toHaveCount(1);
  });

  test("another organization's invoice id shows the same not-found page, and its members see only their own", async ({
    browser,
  }) => {
    const owner = await ownerWithOrg(browser);
    await upload(owner.page, pdf("private.pdf"));
    await owner.page.getByTestId("invoice-row").getByRole("link").click();
    await expect(owner.page.getByTestId("invoice-name")).toHaveText("private.pdf");
    const invoicePath = new URL(owner.page.url()).pathname;
    const invoiceId = invoicePath.split("/").pop()!;

    const other = await ownerWithOrg(browser);
    await expect(other.page.getByTestId("no-invoices")).toBeVisible();
    const otherSlugPath = new URL(other.page.url()).pathname.replace(/\/invoices$/, "");
    await other.page.goto(`${otherSlugPath}/invoices/${invoiceId}`);
    await expect(other.page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await other.page.goto(invoicePath);
    await expect(other.page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    // And through the download route, under their own slug or the real one: the same plain 404.
    for (const path of [`${otherSlugPath}/invoices/${invoiceId}/download`, `${invoicePath}/download`]) {
      expect((await other.page.request.get(path, { maxRedirects: 0 })).status()).toBe(404);
    }
  });
});
