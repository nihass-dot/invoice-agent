import { expect, test, type Page } from "@playwright/test";
import { createOrganization, signInNewUser, uniqueOrgName } from "./helpers/auth";

/** Everything the browser blocked, or would report, because of our Content-Security-Policy. */
function recordViolations(page: Page): string[] {
  const violations: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) violations.push(message.text());
  });
  return violations;
}

/** Server and browser are both done: nothing that is still loading could add a violation. */
async function visit(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
}

test.describe("content security policy", () => {
  test("blocks nothing that the landing page and sign-in need", async ({ page }) => {
    const violations = recordViolations(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await visit(page, "/");
    await expect(page.locator("canvas")).toBeVisible(); // the folding invoice really ran
    await visit(page, "/sign-in");
    await visit(page, "/auth/confirm?token_hash=0123456789abcdef0123456789abcdef");
    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    expect(violations).toEqual([]);
  });

  test("blocks nothing that the signed-in pages need", async ({ page }) => {
    const violations = recordViolations(page);
    await signInNewUser(page, "csp");
    await createOrganization(page, uniqueOrgName("Policy"));
    await expect(page.getByTestId("org-role")).toHaveText("Owner");
    const organization = new URL(page.url()).pathname;
    for (const section of ["", "/invoices", "/approvals", "/settings/members", "/settings/approvals"]) {
      await visit(page, `${organization}${section}`);
    }
    expect(violations).toEqual([]);
  });

  test("does block other sites, so an empty list above means something", async ({ page }) => {
    const violations = recordViolations(page);
    await page.goto("/sign-in");
    await page.evaluate(() => {
      const script = document.createElement("script");
      script.src = "https://other-site.example/script.js";
      document.head.append(script);
    });
    await expect.poll(() => violations.join()).toContain("script-src");
    const sent = await page.evaluate(() =>
      fetch("https://other-site.example/").then(
        () => true,
        () => false,
      ),
    );
    expect(sent).toBe(false);
    await expect.poll(() => violations.join()).toContain("connect-src");
  });
});
