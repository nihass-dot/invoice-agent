import { expect, test } from "@playwright/test";
import { uniqueEmail, waitForMagicLink } from "./helpers/mailpit";

async function requestLink(page: import("@playwright/test").Page, email: string) {
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
}

test.describe("route protection", () => {
  test("an unauthenticated visit to a private page redirects to sign-in and remembers it", async ({
    page,
  }) => {
    await page.goto("/acme/invoices");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Facme%2Finvoices$/);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  });

  test("public pages stay reachable without a session", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Approval Desk" })).toBeVisible();
  });

  test("the sign-in form rejects an invalid email in the browser", async ({ page }) => {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill("not-an-email");
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toHaveCount(0);
  });
});

test.describe("magic-link sign-in", () => {
  test("signing in lands on the page the user asked for, then sign-out locks it again", async ({
    page,
  }) => {
    const email = uniqueEmail("lands-on-next");

    await page.goto("/onboarding");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fonboarding$/);

    await requestLink(page, email);
    await page.goto(await waitForMagicLink(email));

    await expect(page).toHaveURL(/\/onboarding$/);
    await expect(page.getByTestId("signed-in-email")).toHaveText(email);

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);

    await page.goto("/onboarding");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fonboarding$/);
  });

  test("an external next parameter is ignored after sign-in", async ({ page }) => {
    const email = uniqueEmail("external-next");

    await page.goto(`/sign-in?next=${encodeURIComponent("https://evil.example/steal")}`);
    await requestLink(page, email);
    await page.goto(await waitForMagicLink(email));

    // Lands on the default page of THIS site, never on the external URL.
    await expect(page).toHaveURL(/localhost:3000\/onboarding$/);
  });

  test("a signed-in user visiting the sign-in page is sent onward", async ({ page }) => {
    const email = uniqueEmail("skip-sign-in");

    await page.goto("/sign-in");
    await requestLink(page, email);
    await page.goto(await waitForMagicLink(email));
    await expect(page).toHaveURL(/\/onboarding$/);

    await page.goto("/sign-in");
    await expect(page).toHaveURL(/\/onboarding$/);
  });

  test("a session revoked elsewhere lands on the sign-in form, not a redirect loop", async ({
    browser,
  }) => {
    const email = uniqueEmail("revoked");
    const baseURL = "http://localhost:3000";

    // Device A signs in.
    const a = await browser.newContext({ baseURL });
    const pageA = await a.newPage();
    await pageA.goto("/sign-in");
    await requestLink(pageA, email);
    await pageA.goto(await waitForMagicLink(email));
    await expect(pageA).toHaveURL(/\/onboarding$/);

    // Device B signs in as the same user and signs out everywhere (global scope).
    const b = await browser.newContext({ baseURL });
    const pageB = await b.newPage();
    await pageB.goto("/sign-in");
    await requestLink(pageB, email);
    await pageB.goto(await waitForMagicLink(email, { minMessages: 2 }));
    await expect(pageB).toHaveURL(/\/onboarding$/);
    await pageB.getByRole("button", { name: "Sign out" }).click();
    await expect(pageB).toHaveURL(/\/sign-in$/);

    // Device A still holds an unexpired access token, but its session is gone on the server.
    await pageA.goto("/onboarding");
    await expect(pageA).toHaveURL(/\/sign-in\?next=%2Fonboarding$/);
    await expect(pageA.getByLabel("Email")).toBeVisible();

    await a.close();
    await b.close();
  });

  test("a link opened in a browser that did not request it shows a friendly message", async ({
    browser,
  }) => {
    const email = uniqueEmail("other-device");

    const requesting = await browser.newContext();
    const requestPage = await requesting.newPage();
    await requestPage.goto("/sign-in");
    await requestLink(requestPage, email);
    const link = await waitForMagicLink(email);

    // A different browser has no code verifier cookie, so the exchange must fail gracefully.
    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await otherPage.goto(link);

    await expect(otherPage).toHaveURL(/\/sign-in\?.*error=link_invalid/);
    // Match by text: Next.js adds its own role="alert" route announcer, so the role is ambiguous.
    await expect(otherPage.getByText(/invalid, expired/i)).toBeVisible();

    await requesting.close();
    await other.close();
  });

  test("a made-up callback code is rejected without signing anyone in", async ({ page }) => {
    await page.goto("/auth/callback?code=not-a-real-code&next=%2Fonboarding");
    await expect(page).toHaveURL(/\/sign-in\?.*error=link_invalid/);

    await page.goto("/onboarding");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fonboarding$/);
  });
});
