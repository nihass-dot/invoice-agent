// What a person does in the browser, for the tests against the containers. Needs the fake provider.
import { expect, type Browser, type Page } from "@playwright/test";
import { createOrganization, newSignedInUser, uniqueOrgName } from "../e2e/helpers/auth";
import { uniquePdf } from "../src/test/samples";

/** Reloads the invoice's page until it shows this status. */
async function reaches(page: Page, status: string): Promise<void> {
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId("invoice-details")).toContainText(`Status${status}`, { timeout: 3_000 });
  }).toPass({ timeout: 75_000 });
}

/** A new person in a new organization uploads an invoice, and it waits for approval. Returns the open page of it. */
export async function waitingInvoice(browser: Browser, label: string): Promise<{ page: Page; invoice: string }> {
  const { page } = await newSignedInUser(browser, label.toLowerCase());
  await createOrganization(page, uniqueOrgName(label));
  await expect(page.getByTestId("org-role")).toHaveText("Owner");
  await page.goto(`${new URL(page.url()).pathname}/invoices`);
  await page.getByLabel(/Invoice file/).setInputFiles({ name: "invented.pdf", mimeType: "application/pdf", buffer: Buffer.from(uniquePdf()) });
  await page.getByRole("button", { name: "Upload invoice" }).click();
  await expect(page.getByTestId("upload-done")).toBeVisible();
  const invoice = (await page.getByTestId("invoice-row").first().getByRole("link").getAttribute("href"))!;
  await page.goto(invoice);
  await reaches(page, "Waiting for approval");
  return { page, invoice };
}

export async function approve(page: Page, invoice: string): Promise<void> {
  await page.goto(invoice);
  await page.getByRole("link", { name: "Open the approval" }).click();
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByTestId("decision-result")).toHaveText("You approved this invoice.");
  await page.goto(invoice);
  await reaches(page, "Approved");
}
