import { expect, type Browser, type Page } from "@playwright/test";
import { uniqueEmail, waitForMagicLink } from "./mailpit";

/** Opens the newest sign-in email's link in this browser and presses its button. */
export async function openSignInLink(page: Page, email: string, options?: Parameters<typeof waitForMagicLink>[1]) {
  await page.goto(await waitForMagicLink(email, options));
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** Signs a brand-new user in through the real magic-link flow. Returns the email used. */
export async function signInNewUser(page: Page, label: string): Promise<string> {
  const email = uniqueEmail(label);
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await openSignInLink(page, email);
  await expect(page).toHaveURL(/\/onboarding$/);
  return email;
}

/** A fresh, isolated browser context (its own cookies) signed in as a new user. */
export async function newSignedInUser(browser: Browser, label: string) {
  const context = await browser.newContext({ baseURL: "http://localhost:3000" });
  const page = await context.newPage();
  const email = await signInNewUser(page, label);
  return { context, page, email };
}

export async function createOrganization(page: Page, name: string) {
  await page.getByLabel("Organization name").fill(name);
  await page.getByRole("button", { name: "Create organization" }).click();
}

/** A name that is unique per run, so slugs from earlier runs never collide by accident. */
export function uniqueOrgName(label: string): string {
  return `${label} ${Math.random().toString(36).slice(2, 8)}`;
}
