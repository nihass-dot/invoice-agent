import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { createOrganization, newSignedInUser, uniqueOrgName } from "./helpers/auth";

// Issue #57: the keyboard, title and navigation fixes of spec 009, kept from breaking again.

const SECTIONS = ["Dashboard", "Invoices", "Members"] as const;

function sectionLink(page: Page, name: (typeof SECTIONS)[number]) {
  return page.getByRole("navigation", { name: "Main" }).getByRole("link", { name, exact: true });
}

/** The side panel marks this section as the current one, and no other. */
async function expectCurrentSection(page: Page, current: (typeof SECTIONS)[number]) {
  for (const name of SECTIONS) {
    if (name === current) await expect(sectionLink(page, name)).toHaveAttribute("aria-current", "page");
    else await expect(sectionLink(page, name)).not.toHaveAttribute("aria-current", /.*/);
  }
}

async function uploadWithKeyboard(page: Page, name: string) {
  const buffer = Buffer.from(randomBytes(400));
  buffer.write("%PDF-1.7\n", 0, "latin1");
  await page.getByLabel(/Invoice file/).setInputFiles({ name, mimeType: "application/pdf", buffer });
  await page.getByRole("button", { name: "Upload invoice" }).press("Enter");
  await expect(page.getByTestId("upload-done")).toBeVisible();
}

async function ownerWithOrg(browser: Parameters<typeof newSignedInUser>[0]) {
  const owner = await newSignedInUser(browser, "navigator");
  await createOrganization(owner.page, uniqueOrgName("Compass"));
  await expect(owner.page.getByTestId("org-role")).toHaveText("owner");
  return owner;
}

test.describe("navigation", () => {
  test("the organization menu closes on Escape, giving focus back, and on an outside click", async ({ browser }) => {
    const { page, context } = await ownerWithOrg(browser);
    const menu = page.getByTestId("org-switcher");
    const button = menu.locator("summary");
    const link = menu.getByRole("link", { name: "Create organization" });

    await button.press("Enter");
    await expect(link).toBeVisible();
    await link.focus();
    await page.keyboard.press("Escape");
    await expect(link).toBeHidden();
    await expect(button).toBeFocused();

    await button.click();
    await expect(link).toBeVisible();
    await page.getByRole("heading", { level: 1 }).click();
    await expect(link).toBeHidden();
    await context.close();
  });

  test("focus returns to the upload button once the upload is answered", async ({ browser }) => {
    const { page, context } = await ownerWithOrg(browser);
    await sectionLink(page, "Invoices").click();
    await uploadWithKeyboard(page, "focus.pdf");
    await expect(page.getByRole("button", { name: "Upload invoice" })).toBeFocused();
    await context.close();
  });

  test("signed-out pages each have their own title", async ({ page }) => {
    for (const [path, title] of [
      ["/", "Approval Desk"],
      ["/sign-in", "Sign in, Approval Desk"],
      ["/invite/not-a-real-token", "Invitation, Approval Desk"],
    ]) {
      await page.goto(path);
      await expect(page).toHaveTitle(title);
    }
  });

  test("signed-in pages each have their own title, and the side panel marks the current section", async ({ browser }) => {
    const { page, context } = await ownerWithOrg(browser);
    await expect(page).toHaveTitle("Dashboard, Approval Desk");
    await expectCurrentSection(page, "Dashboard");

    await sectionLink(page, "Members").click();
    await expect(page).toHaveTitle("Members, Approval Desk");
    await expectCurrentSection(page, "Members");

    await sectionLink(page, "Invoices").click();
    await expect(page).toHaveTitle("Invoices, Approval Desk");
    await expectCurrentSection(page, "Invoices");

    // A page inside a section keeps that section marked.
    await uploadWithKeyboard(page, "titles.pdf");
    await page.getByTestId("invoice-row").getByRole("link", { name: "titles.pdf" }).click();
    await expect(page.getByTestId("invoice-name")).toHaveText("titles.pdf");
    await expect(page).toHaveTitle("Invoice details, Approval Desk");
    await expectCurrentSection(page, "Invoices");

    await page.goto("/onboarding");
    await expect(page).toHaveTitle("Organizations, Approval Desk");
    await context.close();
  });
});
