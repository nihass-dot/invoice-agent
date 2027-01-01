import { expect, type Locator, type Page } from "@playwright/test";

/** Moves to a control the way a person without a mouse does: Tab, or Shift+Tab when it is further up the page. */
export async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 60; presses++) {
    const where = await target.evaluate((element) => {
      const active = document.activeElement;
      if (active === element) return "here";
      if (!active || active === document.body) return "after";
      return active.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_PRECEDING ? "before" : "after";
    });
    if (where === "here") return;
    await page.keyboard.press(where === "before" ? "Shift+Tab" : "Tab");
  }
  throw new Error(`Tab never reached ${target}`);
}

/** Goes to a control with Tab and presses Enter. */
export async function pressEnterOn(page: Page, target: Locator) {
  await tabTo(page, target);
  await page.keyboard.press("Enter");
}

/** Goes to a field with Tab and types. */
export async function typeInto(page: Page, target: Locator, text: string) {
  await tabTo(page, target);
  await page.keyboard.type(text);
}
