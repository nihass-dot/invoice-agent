import { describe, expect, it } from "vitest";
import { EXTRACTION_MESSAGES, NEEDS_REVIEW_MESSAGE } from "./messages";

// Spec 003 rules 8 and 11: every limit and every failure has a plain message, and the message says which limit it is.
describe("extraction messages", () => {
  it("says which limit was reached, in words and with the number", () => {
    expect(EXTRACTION_MESSAGES.invoice_run_limit).toMatch(/already been read three times/);
    expect(EXTRACTION_MESSAGES.daily_limit).toMatch(/50 readings for today/);
    expect(EXTRACTION_MESSAGES.daily_limit).toMatch(/midnight UTC/);
    expect(EXTRACTION_MESSAGES.too_many_running).toMatch(/two invoices being read/);
    expect(EXTRACTION_MESSAGES.run_in_progress).toMatch(/already running/);
  });

  it("tells the person that an outage or quota failure did not use up one of the three tries", () => {
    expect(EXTRACTION_MESSAGES.provider_unavailable).toMatch(/did not use up one of your three tries/);
    expect(EXTRACTION_MESSAGES.provider_quota).toMatch(/did not use up one of your three tries/);
  });

  it("has a different, plain message for every failure and none that shows a code, a path or markup", () => {
    const messages = Object.values(EXTRACTION_MESSAGES);
    expect(messages.length).toBeGreaterThanOrEqual(14);
    expect(new Set(messages).size).toBe(messages.length);
    for (const message of [...messages, NEEDS_REVIEW_MESSAGE]) {
      expect(message.length).toBeGreaterThan(20);
      expect(message).not.toMatch(/[_<>{}]|\b(null|undefined|error code|stack)\b/i);
    }
  });
});
