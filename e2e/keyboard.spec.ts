import { randomBytes } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { withoutApproval } from "../src/test/database";
import { newSignedInUser, uniqueOrgName } from "./helpers/auth";
import { pressEnterOn, tabTo, typeInto } from "./helpers/keyboard";

// Issue #56: every flow without a mouse. After each step the focus is somewhere useful, and the result is in a place that a
// screen reader reads out: an alert, a status, or the element that has the focus. (What NVDA really says needs a person.)

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const section = (page: Page, name: string) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name, exact: true });

/** Creates an organization from /onboarding with the keyboard. */
async function createOrganizationByKeyboard(page: Page, name: string) {
  await typeInto(page, page.getByLabel("Organization name"), name);
  await page.keyboard.press("Enter");
  // The new page says where you are: its heading, which is the organization's name, has the focus.
  await expect(page.getByRole("heading", { level: 1, name })).toBeFocused();
  return new URL(page.url()).pathname;
}

async function ownerByKeyboard(browser: Browser) {
  const owner = await newSignedInUser(browser, "keys");
  const name = uniqueOrgName("Keys");
  const orgPath = await createOrganizationByKeyboard(owner.page, name);
  return { ...owner, name, orgPath };
}

async function chooseFile(page: Page, name: string, buffer: Buffer) {
  await tabTo(page, page.getByLabel(/Invoice file/));
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.keyboard.press("Enter")]);
  await chooser.setFiles({ name, mimeType: "application/pdf", buffer });
}

function pdf(size = 400) {
  const buffer = Buffer.from(randomBytes(size));
  buffer.write("%PDF-1.7\n", 0, "latin1");
  return buffer;
}

test.describe("without a mouse", () => {
  test("create an organization, invite, accept, change a role, remove, revoke and leave", async ({ browser }) => {
    test.slow(); // Three people and every step one key at a time.
    const { page, context, name, orgPath } = await ownerByKeyboard(browser);
    await pressEnterOn(page, section(page, "Members"));
    await expect(page.getByTestId("only-owner")).toBeVisible(); // An only owner is told, and gets no button.
    await expect(button(page, "Leave organization")).toHaveCount(0);

    async function invite(email: string) {
      await typeInto(page, page.getByRole("textbox", { name: "Email" }), email);
      await pressEnterOn(page, button(page, "Create invitation"));
      await expect(page.getByTestId("invite-result")).toContainText(`Invitation created for ${email} as Member.`);
      await expect(button(page, "Create invitation")).toBeFocused();
      const link = page.getByTestId("invitation-link");
      await tabTo(page, link);
      return link.inputValue();
    }

    // Accept: the organization's name has the focus on arrival.
    const joiner = await newSignedInUser(browser, "joins");
    const leaver = await newSignedInUser(browser, "leaves");
    for (const person of [joiner, leaver]) {
      await person.page.goto(await invite(person.email));
      await pressEnterOn(person.page, button(person.page, "Accept invitation"));
      await expect(person.page.getByRole("heading", { level: 1, name })).toBeFocused();
    }

    // Copying is said, and a third invitation stays open to be revoked.
    const guest = `guest-${Date.now()}@example.com`;
    await invite(guest);
    await pressEnterOn(page, page.getByRole("button", { name: /Copy link/ }));
    await expect(page.getByTestId("copy-result")).toHaveText(/Link copied|could not be copied/);

    await page.reload();
    const role = page.getByLabel(`Role for ${joiner.email}`, { exact: true });
    await tabTo(page, role);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(role).toHaveValue("admin");
    await pressEnterOn(page, button(page, `Save role for ${joiner.email}`));
    const people = page.getByTestId("people-result");
    await expect(people).toHaveText(`${joiner.email} now has the role Admin.`);
    await expect(button(page, `Save role for ${joiner.email}`)).toBeFocused(); // You keep your place in the list.

    // A row disappears, so the line that says so takes the focus, and not the older result above it.
    await pressEnterOn(page, button(page, `Revoke invitation for ${guest}`));
    await expect(page.getByTestId("no-pending")).toBeVisible();
    await expect(page.getByTestId("pending-result")).toHaveText(`The invitation for ${guest} was revoked.`);
    await expect(page.getByTestId("pending-result")).toBeFocused();

    await pressEnterOn(page, button(page, `Remove ${joiner.email}`));
    await expect(page.getByTestId(`member-${joiner.email}`)).toHaveCount(0);
    await expect(people).toHaveText(`${joiner.email} was removed from the organization.`);
    await expect(people).toBeFocused();

    await leaver.page.goto(`${orgPath}/settings/members`);
    await pressEnterOn(leaver.page, button(leaver.page, "Leave organization"));
    await expect(leaver.page.getByTestId("left-notice")).toHaveText("You left the organization.");
    await expect(leaver.page.getByTestId("left-notice")).toBeFocused();

    await Promise.all([context.close(), joiner.context.close(), leaver.context.close()]);
  });

  test("an error is said again each time, and the focus stays on the button", async ({ browser }) => {
    const { page, context } = await newSignedInUser(browser, "errs");
    await typeInto(page, page.getByLabel("Organization name"), "   ");
    const alert = page.getByRole("alert").filter({ hasText: "between 2 and 60" });
    await pressEnterOn(page, button(page, "Create organization"));
    await expect(alert).toBeVisible();
    await expect(button(page, "Create organization")).toBeFocused();

    // The same answer twice: the alert is a new element, which is what makes a screen reader say it again.
    await alert.evaluate((element) => element.setAttribute("data-old", ""));
    await typeInto(page, page.getByLabel("Organization name"), "   ");
    await pressEnterOn(page, button(page, "Create organization"));
    await expect(alert).toBeVisible();
    await expect(page.locator("[data-old]")).toHaveCount(0);
    await context.close();
  });

  test("upload, a wrong file, a file that is too large, download, details and delete", async ({ browser }) => {
    test.slow();
    const { page, context } = await ownerByKeyboard(browser);
    // Playwright catches file dialogs only while somebody listens, and starting to can come later than the key press. So
    // listen from the beginning.
    page.on("filechooser", () => {});
    await pressEnterOn(page, section(page, "Invoices"));

    await chooseFile(page, "wrong.pdf", Buffer.from("MZ not a PDF"));
    await pressEnterOn(page, button(page, "Upload invoice"));
    const error = page.getByTestId("upload-error");
    await expect(error).toContainText("PDF, PNG and JPEG");
    await expect(error).toHaveRole("alert");
    await expect(button(page, "Upload invoice")).toBeFocused();

    await chooseFile(page, "large.pdf", pdf(4 * 1024 * 1024 + 1));
    await expect(error).toContainText("larger than 4 MB");
    await expect(page.getByLabel(/Invoice file/)).toBeFocused();

    await chooseFile(page, "right.pdf", pdf());
    await pressEnterOn(page, button(page, "Upload invoice"));
    await expect(page.getByRole("status").filter({ hasText: "Invoice uploaded." })).toBeVisible();
    await expect(button(page, "Upload invoice")).toBeFocused();

    await pressEnterOn(page, page.getByRole("link", { name: "View it" }));
    await expect(page.getByTestId("invoice-name")).toHaveText("right.pdf");
    const [download] = await Promise.all([page.waitForEvent("download"), pressEnterOn(page, page.getByTestId("download-link"))]);
    expect(download.suggestedFilename()).toBe("right.pdf");

    // The long SHA-256 value is out of the way until it is asked for.
    const details = page.getByTestId("technical-details");
    await expect(details.getByText("SHA-256")).toBeHidden();
    await pressEnterOn(page, details.locator("summary"));
    await expect(details.getByText("SHA-256")).toBeVisible();

    // Only an invoice without an approval can be deleted.
    await withoutApproval(new URL(page.url()).pathname.split("/").pop()!);
    await page.reload();
    await pressEnterOn(page, button(page, "Delete invoice"));
    await expect(page.getByTestId("delete-warning")).toHaveRole("alert");
    await expect(button(page, "Cancel")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(button(page, "Delete invoice")).toBeFocused();
    await page.keyboard.press("Enter");
    await pressEnterOn(page, button(page, "Yes, delete it"));
    await expect(page.getByTestId("deleted-notice")).toHaveText("The invoice was deleted.");
    await expect(page.getByTestId("deleted-notice")).toBeFocused();
    await expect(page.getByTestId("no-invoices")).toBeVisible();

    // Coming back to this page later does not move the focus to the old result.
    await pressEnterOn(page, section(page, "Members"));
    await expect(page.getByTestId("member-list")).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId("deleted-notice")).toBeVisible();
    await expect(page.getByTestId("deleted-notice")).not.toBeFocused();
    await context.close();
  });
});
