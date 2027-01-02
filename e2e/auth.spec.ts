import { expect, test } from "@playwright/test";
import { openSignInLink } from "./helpers/auth";
import { uniqueEmail, waitForMagicLink, waitForSignInCode } from "./helpers/mailpit";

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
    await expect(page.getByRole("heading", { name: "Invoices read, checked and signed off" })).toBeVisible();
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
    await openSignInLink(page, email);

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
    await openSignInLink(page, email);

    // Lands on the default page of THIS site, never on the external URL.
    await expect(page).toHaveURL(/localhost:3000\/onboarding$/);
  });

  test("a signed-in user visiting the sign-in page is sent onward", async ({ page }) => {
    const email = uniqueEmail("skip-sign-in");

    await page.goto("/sign-in");
    await requestLink(page, email);
    await openSignInLink(page, email);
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
    await openSignInLink(pageA, email);
    await expect(pageA).toHaveURL(/\/onboarding$/);

    // Device B signs in as the same user and signs out everywhere (global scope).
    const b = await browser.newContext({ baseURL });
    const pageB = await b.newPage();
    await pageB.goto("/sign-in");
    await requestLink(pageB, email);
    await openSignInLink(pageB, email, { minMessages: 2 });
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

  test("opening the link signs nobody in, as a mail scanner would; the button does, on any device", async ({
    browser,
  }) => {
    const email = uniqueEmail("other-device");

    const requesting = await browser.newContext();
    const requestPage = await requesting.newPage();
    await requestPage.goto("/sign-in?next=%2Fonboarding%3Ffrom%3Dlink");
    await requestLink(requestPage, email);
    const link = await waitForMagicLink(email);

    const scanner = await browser.newContext();
    const scannerPage = await scanner.newPage();
    await scannerPage.goto(link);
    await expect(scannerPage.getByRole("button", { name: "Sign in" })).toBeVisible();
    await scannerPage.goto("/onboarding");
    await expect(scannerPage).toHaveURL(/\/sign-in\?next=%2Fonboarding$/);

    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await otherPage.goto(link);
    await otherPage.getByRole("button", { name: "Sign in" }).click();
    await expect(otherPage).toHaveURL(/\/onboarding\?from=link$/);
    await expect(otherPage.getByTestId("signed-in-email")).toHaveText(email);

    // The link is used up now.
    await scannerPage.goto(link);
    await scannerPage.getByRole("button", { name: "Sign in" }).click();
    await expect(scannerPage.getByText(/expired or was already used/)).toBeVisible();
    await scannerPage.getByRole("link", { name: "Ask for a new email" }).click();
    await expect(scannerPage.getByLabel("Email")).toBeVisible();

    await requesting.close();
    await scanner.close();
    await other.close();
  });

  test("the button works before the page's script has loaded", async ({ page, browser }) => {
    const email = uniqueEmail("noscript");
    await page.goto("/sign-in");
    await requestLink(page, email);
    // The page is streamed, so the few inline lines that put its parts in place still run. The app's own files never arrive.
    const context = await browser.newContext({ baseURL: "http://localhost:3000" });
    await context.route("**/_next/static/**/*.js", (route) => route.abort());
    const plain = await context.newPage();
    await openSignInLink(plain, email);
    await expect(plain).toHaveURL(/\/onboarding$/);
    await context.close();
  });

  test("the code from the email signs in with the keyboard alone, after a wrong one is refused", async ({ page }) => {
    const email = uniqueEmail("typed-code");
    await page.goto("/sign-in?next=%2Fonboarding%3Ffrom%3Dcode");
    await requestLink(page, email);
    const code = await waitForSignInCode(email);
    const wrong = code === "000000" ? "111111" : "000000";

    const field = page.getByLabel("Code from the email");
    await expect(field).toHaveAttribute("autocomplete", "one-time-code");
    await field.fill(wrong);
    await field.press("Enter");
    await expect(page.getByText(/code is wrong or has expired/)).toBeVisible();
    await expect(field).toHaveAccessibleDescription(/wrong or has expired/);

    await field.fill(code);
    await field.press("Enter");
    await expect(page).toHaveURL(/\/onboarding\?from=code$/);
    await expect(page.getByTestId("signed-in-email")).toHaveText(email);
  });

  test("a made-up callback code is rejected without signing anyone in", async ({ page }) => {
    await page.goto("/auth/callback?code=not-a-real-code&next=%2Fonboarding");
    await expect(page).toHaveURL(/\/sign-in\?.*error=link_invalid/);

    await page.goto("/onboarding");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fonboarding$/);
  });
});
