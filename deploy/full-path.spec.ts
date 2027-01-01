import { expect, test } from "@playwright/test";
import { createOrganization, newSignedInUser, uniqueOrgName } from "../e2e/helpers/auth";
import { uniquePdf } from "../src/test/samples";

// Spec 006 criterion 17: every part works with the others. What each part does in detail is tested in e2e/.
test("an invented invoice goes from upload to approved", async ({ browser }) => {
  const { page } = await newSignedInUser(browser, "smoke");
  await createOrganization(page, uniqueOrgName("Smoke"));
  await expect(page.getByTestId("org-role")).toHaveText("Owner");
  const organization = new URL(page.url()).pathname;

  await page.goto(`${organization}/invoices`);
  await page.getByLabel(/Invoice file/).setInputFiles({ name: "smoke.pdf", mimeType: "application/pdf", buffer: Buffer.from(uniquePdf()) });
  await page.getByRole("button", { name: "Upload invoice" }).click();
  await expect(page.getByTestId("upload-done")).toBeVisible();
  const invoice = (await page.getByTestId("invoice-row").first().getByRole("link").getAttribute("href"))!;
  await page.goto(invoice);

  const reaches = (status: string) =>
    expect(async () => {
      await page.reload();
      await expect(page.getByTestId("invoice-details")).toContainText(`Status${status}`, { timeout: 3_000 });
    }).toPass({ timeout: 75_000 });

  await reaches("Waiting for approval");
  await page.getByRole("link", { name: "Open the approval" }).click();
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByTestId("decision-result")).toHaveText("You approved this invoice.");
  await page.goto(invoice);
  await reaches("Approved");
});
