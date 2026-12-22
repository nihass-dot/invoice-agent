import type { Page } from "@playwright/test";

/** The role menu of the "Invite someone" form (the roster has its own per-person role menus). */
export function inviteRole(page: Page) {
  return page
    .getByRole("region", { name: "Invite someone" })
    .locator('select[name="role"]');
}
