import { expect, test, type Browser } from "@playwright/test";
import {
  createOrganization,
  newSignedInUser,
  uniqueOrgName,
} from "./helpers/auth";
import { inviteRole } from "./helpers/members";

/** An owner with an organization, and a second signed-in person who has joined it as `role`. */
async function orgWithMember(browser: Browser, role: "member" | "admin") {
  const owner = await newSignedInUser(browser, "boss");
  const name = uniqueOrgName("Crew");
  await createOrganization(owner.page, name);
  await expect(owner.page.getByTestId("org-role")).toHaveText("owner");
  const orgPath = new URL(owner.page.url()).pathname;
  await owner.page.getByRole("link", { name: "Members" }).click();

  const joiner = await newSignedInUser(browser, "crew");
  await owner.page.getByLabel("Email").fill(joiner.email);
  await inviteRole(owner.page).selectOption(role);
  await owner.page.getByRole("button", { name: "Create invitation" }).click();
  const link = await owner.page.getByTestId("invitation-link").inputValue();

  await joiner.page.goto(link);
  await joiner.page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(joiner.page).toHaveURL(new RegExp(`${orgPath}$`));

  await owner.page.reload();
  return { owner, joiner, orgPath, name };
}

test.describe("members", () => {
  test("an owner promotes a member, then removes them and they lose access", async ({
    browser,
  }) => {
    const { owner, joiner, orgPath } = await orgWithMember(browser, "member");

    const row = owner.page.getByTestId(`member-${joiner.email}`);
    await expect(row).toBeVisible();
    await expect(
      row.getByLabel(`Role for ${joiner.email}`, { exact: true }),
    ).toHaveValue("member");

    await row
      .getByLabel(`Role for ${joiner.email}`, { exact: true })
      .selectOption("admin");
    // Wait for the server action to finish before reloading, or the reload can cancel it.
    const saved = owner.page.waitForResponse(
      (response) => response.request().method() === "POST",
    );
    await row
      .getByRole("button", { name: `Save role for ${joiner.email}` })
      .click();
    await saved;
    await expect(
      row.getByRole("button", { name: `Save role for ${joiner.email}` }),
    ).toHaveText("Save");

    // Reloaded from the database: the change stuck.
    await owner.page.reload();
    await expect(
      owner.page.getByLabel(`Role for ${joiner.email}`, { exact: true }),
    ).toHaveValue("admin");

    await owner.page
      .getByRole("button", { name: `Remove ${joiner.email}` })
      .click();
    await expect(owner.page.getByTestId(`member-${joiner.email}`)).toHaveCount(
      0,
    );

    await joiner.page.goto(orgPath);
    await expect(
      joiner.page.getByRole("heading", { name: "Page not found" }),
    ).toBeVisible();

    await joiner.context.close();
    await owner.context.close();
  });

  test("a plain member sees the roster but has no management controls, and can leave", async ({
    browser,
  }) => {
    const { owner, joiner, orgPath } = await orgWithMember(browser, "member");

    await joiner.page.goto(`${orgPath}/settings/members`);
    await expect(
      joiner.page.getByTestId(`member-${joiner.email}`),
    ).toBeVisible();
    await expect(
      joiner.page.getByTestId("member-list").getByRole("listitem"),
    ).toHaveCount(2);
    await expect(
      joiner.page.getByText("Only owners and admins can invite"),
    ).toBeVisible();
    await expect(
      joiner.page.getByRole("button", { name: /^Remove / }),
    ).toHaveCount(0);
    await expect(
      joiner.page.getByRole("button", { name: "Create invitation" }),
    ).toHaveCount(0);
    await expect(joiner.page.getByTestId(`role-${owner.email}`)).toHaveText(
      "owner",
    );

    await joiner.page
      .getByRole("button", { name: "Leave organization" })
      .click();
    await expect(joiner.page).toHaveURL(/\/onboarding$/);
    await joiner.page.goto(orgPath);
    await expect(
      joiner.page.getByRole("heading", { name: "Page not found" }),
    ).toBeVisible();

    await joiner.context.close();
    await owner.context.close();
  });

  test("the only owner cannot leave, and is told why", async ({ browser }) => {
    const owner = await newSignedInUser(browser, "solo");
    await createOrganization(owner.page, uniqueOrgName("Solo"));
    await expect(owner.page.getByTestId("org-role")).toHaveText("owner");
    const orgPath = new URL(owner.page.url()).pathname;
    await owner.page.getByRole("link", { name: "Members" }).click();

    await owner.page
      .getByRole("button", { name: "Leave organization" })
      .click();
    await expect(
      owner.page.getByRole("alert").filter({ hasText: "at least one owner" }),
    ).toBeVisible();

    // Still an owner, still inside.
    await owner.page.goto(orgPath);
    await expect(owner.page.getByTestId("org-role")).toHaveText("owner");
    await owner.context.close();
  });

  test("an admin can manage members below owner but sees no controls for the owner", async ({
    browser,
  }) => {
    const { owner, joiner, orgPath } = await orgWithMember(browser, "admin");

    await joiner.page.goto(`${orgPath}/settings/members`);
    await expect(
      joiner.page.getByRole("heading", { name: "Members" }),
    ).toBeVisible();

    // The owner's row is read-only text for an admin: no role menu, no remove button.
    await expect(joiner.page.getByTestId(`role-${owner.email}`)).toHaveText(
      "owner",
    );
    await expect(
      joiner.page.getByRole("button", { name: `Remove ${owner.email}` }),
    ).toHaveCount(0);
    // The invite role menu never offers owner to an admin.
    await expect(
      inviteRole(joiner.page).locator("option[value=owner]"),
    ).toHaveCount(0);

    await joiner.context.close();
    await owner.context.close();
  });
});

test.describe("organization switcher", () => {
  test("lists only your own organizations and moves between them", async ({
    browser,
  }) => {
    const alice = await newSignedInUser(browser, "alice");
    const first = uniqueOrgName("Alpha");
    await createOrganization(alice.page, first);
    await expect(alice.page.getByTestId("org-role")).toHaveText("owner");

    // Someone else's organization must never appear.
    const bob = await newSignedInUser(browser, "bob");
    const bobsOrg = uniqueOrgName("Bobs");
    await createOrganization(bob.page, bobsOrg);
    await expect(bob.page.getByTestId("org-role")).toHaveText("owner");

    // Alice creates a second organization from the switcher.
    await alice.page
      .locator('[data-testid="org-switcher"]:visible')
      .getByText("Switch organization")
      .click();
    await alice.page.getByRole("link", { name: "Create organization" }).click();
    await expect(alice.page.getByTestId("my-organizations")).toContainText(
      first,
    );
    const second = uniqueOrgName("Beta");
    await createOrganization(alice.page, second);
    await expect(
      alice.page.locator('[data-testid="org-name"]:visible'),
    ).toHaveText(second);

    const switcher = alice.page.locator('[data-testid="org-switcher"]:visible');
    await switcher.getByText("Switch organization").click();
    await expect(switcher.getByRole("link", { name: first })).toBeVisible();
    await expect(switcher.getByRole("link", { name: second })).toBeVisible();
    await expect(switcher).not.toContainText(bobsOrg);

    await switcher.getByRole("link", { name: first }).click();
    await expect(
      alice.page.locator('[data-testid="org-name"]:visible'),
    ).toHaveText(first);

    await alice.context.close();
    await bob.context.close();
  });
  // Issue #28: the menu never keeps showing a role the server refused.
  test("a refused role choice does not stay selected", async ({ browser }) => {
    const owner = await newSignedInUser(browser, "lone");
    await createOrganization(owner.page, uniqueOrgName("Lone"));
    await owner.page.getByRole("link", { name: "Members" }).click();

    const menu = owner.page.getByLabel(`Role for ${owner.email}`, { exact: true });
    await expect(menu).toHaveValue("owner");
    await menu.selectOption("admin");
    await owner.page.getByRole("button", { name: `Save role for ${owner.email}` }).click();

    await expect(owner.page.getByRole("alert").filter({ hasText: "at least one owner" })).toBeVisible();
    await expect(menu).toHaveValue("owner");
    await owner.context.close();
  });
});
