import { expect, test } from "@playwright/test";
import {
  createOrganization,
  newSignedInUser,
  signInNewUser,
  uniqueOrgName,
} from "./helpers/auth";

test.describe("organizations", () => {
  test("a signed-in user creates an organization and becomes its owner", async ({ page }) => {
    await signInNewUser(page, "create-org");
    const name = uniqueOrgName("Acme");

    await createOrganization(page, name);

    // Lands inside the new organization, as its owner. The role is read back from the
    // memberships table (through RLS), so this proves the membership row exists.
    await expect(page).toHaveURL(/\/acme-[a-z0-9]{6}$/);
    await expect(page.getByTestId("org-name")).toHaveText(name);
    await expect(page.getByTestId("org-role")).toHaveText("owner");
  });

  test("a non-member gets the not-found page, the same as for an unknown organization", async ({
    browser,
  }) => {
    const owner = await newSignedInUser(browser, "owner");
    await createOrganization(owner.page, uniqueOrgName("Private"));
    await expect(owner.page.getByTestId("org-role")).toHaveText("owner");
    const orgPath = new URL(owner.page.url()).pathname;

    const stranger = await newSignedInUser(browser, "stranger");
    await stranger.page.goto(orgPath);
    await expect(stranger.page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(stranger.page).toHaveTitle("Page not found, Approval Desk");
    await expect(stranger.page.getByTestId("org-name")).toHaveCount(0);

    // An organization that does not exist looks exactly the same (no way to probe for names).
    await stranger.page.goto("/no-such-organization-here");
    await expect(stranger.page.getByRole("heading", { name: "Page not found" })).toBeVisible();

    await owner.context.close();
    await stranger.context.close();
  });

  test("two organizations with the same name get different slugs", async ({ browser }) => {
    const name = uniqueOrgName("Collide");
    const first = await newSignedInUser(browser, "first");
    const second = await newSignedInUser(browser, "second");

    await createOrganization(first.page, name);
    await expect(first.page.getByTestId("org-role")).toHaveText("owner");
    await createOrganization(second.page, name);
    await expect(second.page.getByTestId("org-role")).toHaveText("owner");

    const firstSlug = new URL(first.page.url()).pathname;
    const secondSlug = new URL(second.page.url()).pathname;
    expect(secondSlug).not.toBe(firstSlug);
    // The second one carries a random suffix and both are independent organizations.
    expect(secondSlug).toMatch(new RegExp(`^${firstSlug}-[a-z0-9]{6}$`));

    // Each owner only sees their own: the first user cannot open the second organization.
    await first.page.goto(secondSlug);
    await expect(first.page.getByRole("heading", { name: "Page not found" })).toBeVisible();

    await first.context.close();
    await second.context.close();
  });

  test("a name that is too short after trimming is rejected by the server", async ({ page }) => {
    await signInNewUser(page, "short-name");

    // "  a  " passes the browser's minLength check but is one character once trimmed.
    await createOrganization(page, "  a  ");

    await expect(page.getByRole("alert").filter({ hasText: "between 2 and 60" })).toBeVisible();
    await expect(page).toHaveURL(/\/onboarding$/);
  });

  test("an unauthenticated visit to an organization page goes to sign-in", async ({ page }) => {
    await page.goto("/acme/invoices");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Facme%2Finvoices$/);
  });
});
