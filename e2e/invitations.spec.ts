import { expect, test, type Page } from "@playwright/test";
import { createOrganization, signInNewUser, uniqueOrgName } from "./helpers/auth";
import { inviteRole } from "./helpers/members";

async function openMembersPage(page: Page) {
  await page.getByRole("link", { name: "Members" }).click();
  await expect(page.getByRole("heading", { name: "Members" })).toBeVisible();
}

async function invite(page: Page, email: string, role?: string) {
  await page.getByLabel("Email").fill(email);
  if (role) await inviteRole(page).selectOption(role);
  await page.getByRole("button", { name: "Create invitation" }).click();
}

test.describe("invitations", () => {
  test("an owner creates an invitation, copies the link once, and revokes it", async ({ page }) => {
    await signInNewUser(page, "inviter");
    await createOrganization(page, uniqueOrgName("Inviters"));
    await expect(page.getByTestId("org-role")).toHaveText("Owner");
    await openMembersPage(page);
    await expect(page.getByTestId("no-pending")).toBeVisible();

    const invitee = `guest-${Date.now()}@example.com`;
    await invite(page, invitee, "approver");

    // The link is shown once, in full, on this origin.
    const link = page.getByTestId("invitation-link");
    await expect(link).toHaveValue(/^http:\/\/localhost:3000\/invite\/[A-Za-z0-9_-]{43}$/);
    await expect(page.getByTestId("invite-result")).toContainText(invitee);
    await page.getByRole("button", { name: "Copy link" }).click();
    await expect(page.getByRole("button", { name: /Copied|Select and copy/ })).toBeVisible();

    // It is listed as pending (with its role and expiry) and the form is ready for the next one.
    const pending = page.getByTestId("pending-list");
    await expect(pending).toContainText(invitee);
    await expect(pending).toContainText("Approver");
    await expect(pending).toContainText("expires");

    // Gone after a reload: the page never receives the raw token again.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Pending invitations" })).toBeVisible();
    await expect(page.getByTestId("invitation-link")).toHaveCount(0);
    await expect(page.getByTestId("pending-list")).toContainText(invitee);

    // Revoke removes it.
    await page.getByRole("button", { name: `Revoke invitation for ${invitee}` }).click();
    await expect(page.getByTestId("no-pending")).toBeVisible();
  });

  test("inviting the same email again replaces the earlier invitation", async ({ page }) => {
    await signInNewUser(page, "replacer");
    await createOrganization(page, uniqueOrgName("Replacers"));
    await openMembersPage(page);

    const invitee = `twice-${Date.now()}@example.com`;
    await invite(page, invitee, "member");
    const first = await page.getByTestId("invitation-link").inputValue();

    await invite(page, invitee, "admin");
    await expect(page.getByTestId("invitation-link")).not.toHaveValue(first);

    const rows = page.getByTestId("pending-list").getByRole("listitem");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Admin");
  });

  test("cannot invite someone who is already a member, and rejects a bad email", async ({ page }) => {
    const ownEmail = await signInNewUser(page, "self-invite");
    await createOrganization(page, uniqueOrgName("Selfies"));
    await openMembersPage(page);

    await invite(page, ownEmail, "member");
    await expect(page.getByRole("alert").filter({ hasText: "already a member" })).toBeVisible();
    await expect(page.getByTestId("no-pending")).toBeVisible();

    // The browser blocks an invalid address; "a@b" passes the browser check but not the server's.
    await invite(page, "a@b", "member");
    await expect(page.getByRole("alert").filter({ hasText: "valid email" })).toBeVisible();
    await expect(page.getByTestId("no-pending")).toBeVisible();
  });
});
