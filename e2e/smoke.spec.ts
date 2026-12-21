import { expect, test } from "@playwright/test";

test("placeholder home page renders", async ({ page }) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Approval Desk" }),
  ).toBeVisible();
});
