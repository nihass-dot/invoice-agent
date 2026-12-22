import { expect, test, type Browser, type Page } from "@playwright/test";
import { createOrganization, newSignedInUser, uniqueOrgName } from "./helpers/auth";
import { inviteRole } from "./helpers/members";
import { uniqueEmail, waitForMagicLink } from "./helpers/mailpit";

/** An owner with a fresh organization, ready to invite. Returns the page on the members screen. */
async function ownerWithOrg(browser: Browser) {
  const owner = await newSignedInUser(browser, "host");
  await createOrganization(owner.page, uniqueOrgName("Hosts"));
  await expect(owner.page.getByTestId("org-role")).toHaveText("owner");
  const orgPath = new URL(owner.page.url()).pathname;
  await owner.page.getByRole("link", { name: "Members" }).click();
  await expect(owner.page.getByRole("heading", { name: "Members" })).toBeVisible();
  return { ...owner, orgPath };
}

async function createInvite(page: Page, email: string, role: string) {
  await page.getByLabel("Email").fill(email);
  await inviteRole(page).selectOption(role);
  await page.getByRole("button", { name: "Create invitation" }).click();
  const link = page.getByTestId("invitation-link");
  await expect(link).toHaveValue(/\/invite\//);
  return link.inputValue();
}

test.describe("accepting an invitation", () => {
  test("a signed-out invitee signs in, comes back to the link, and joins", async ({ browser }) => {
    const owner = await ownerWithOrg(browser);
    const inviteeEmail = uniqueEmail("joiner");
    const link = await createInvite(owner.page, inviteeEmail, "approver");

    // A second browser context: a different person on a different device, signed out.
    const guest = await browser.newContext({ baseURL: "http://localhost:3000" });
    const page = await guest.newPage();
    await page.goto(link);
    await expect(page.getByRole("heading", { name: "Join an organization" })).toBeVisible();
    await page.getByRole("link", { name: "Sign in to continue" }).click();
    await expect(page).toHaveURL(/\/sign-in\?next=%2Finvite%2F/);

    await page.getByLabel("Email").fill(inviteeEmail);
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    await page.goto(await waitForMagicLink(inviteeEmail));

    // Back on the invitation, signed in as the invited address.
    await expect(page).toHaveURL(/\/invite\//);
    await expect(page.getByTestId("signed-in-email")).toHaveText(inviteeEmail);
    await page.getByRole("button", { name: "Accept invitation" }).click();

    // Inside the organization with the invited role.
    await expect(page).toHaveURL(new RegExp(`${owner.orgPath}$`));
    await expect(page.getByTestId("org-role")).toHaveText("approver");

    // Opening the link again does not create anything: it was used.
    await page.goto(link);
    await page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "already been used" })).toBeVisible();

    // The owner no longer sees it as pending.
    await owner.page.reload();
    await expect(owner.page.getByTestId("no-pending")).toBeVisible();

    await guest.close();
    await owner.context.close();
  });

  test("a different signed-in email cannot use the link and sees only the domain", async ({ browser }) => {
    const owner = await ownerWithOrg(browser);
    const invitedEmail = uniqueEmail("invited");
    const link = await createInvite(owner.page, invitedEmail, "member");

    const intruder = await newSignedInUser(browser, "intruder");
    await intruder.page.goto(link);
    await intruder.page.getByRole("button", { name: "Accept invitation" }).click();

    // Match by text (Next adds its own empty role="alert" announcer). Only the domain is shown.
    await expect(intruder.page.getByRole("alert").filter({ hasText: "example.com" })).toBeVisible();
    await expect(intruder.page.locator("body")).not.toContainText(invitedEmail);

    // No membership: the organization still looks like it does not exist to them.
    await intruder.page.goto(owner.orgPath);
    await expect(intruder.page.getByRole("heading", { name: "Page not found" })).toBeVisible();

    await intruder.context.close();
    await owner.context.close();
  });

  test("a revoked invitation cannot be accepted", async ({ browser }) => {
    const owner = await ownerWithOrg(browser);
    const invitee = await newSignedInUser(browser, "late");
    const link = await createInvite(owner.page, invitee.email, "member");

    await owner.page.getByRole("button", { name: `Revoke invitation for ${invitee.email}` }).click();
    await expect(owner.page.getByTestId("no-pending")).toBeVisible();

    await invitee.page.goto(link);
    await invitee.page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(invitee.page.getByRole("alert").filter({ hasText: "cancelled" })).toBeVisible();

    await invitee.page.goto(owner.orgPath);
    await expect(invitee.page.getByRole("heading", { name: "Page not found" })).toBeVisible();

    await invitee.context.close();
    await owner.context.close();
  });

  test("a link that cannot be a token shows a friendly message", async ({ page }) => {
    await page.goto("/invite/not-a-real-token");
    await expect(page.getByRole("alert").filter({ hasText: "not valid" })).toBeVisible();

    // A well-formed token passes the format check, so a signed-out visitor is asked to sign in first.
    await page.goto(`/invite/${"A".repeat(43)}`);
    await expect(page.getByRole("link", { name: "Sign in to continue" })).toBeVisible();
  });
});
