import { test } from "@playwright/test";
import { approve, waitingInvoice } from "./invoice";

// Spec 006 criterion 17: every part works with the others. What each part does in detail is tested in e2e/.
test("an invented invoice goes from upload to approved", async ({ browser }) => {
  const { page, invoice } = await waitingInvoice(browser, "Smoke");
  await approve(page, invoice);
});
