import { describe, expect, it } from "vitest";
import { UPLOAD_MESSAGES } from "./messages";

describe("upload messages", () => {
  it("has a distinct, plain-words message for every failure", () => {
    const messages = Object.values(UPLOAD_MESSAGES);
    expect(new Set(messages).size).toBe(messages.length);
    for (const message of messages) {
      expect(message.length).toBeGreaterThan(20);
      // No internal codes (snake_case) reach the person.
      expect(message).not.toMatch(/[a-z]+_[a-z]+/);
    }
  });

  it("names the allowed types and the size limits where they matter", () => {
    expect(UPLOAD_MESSAGES.unsupported_type).toMatch(/PDF, PNG and JPEG/);
    expect(UPLOAD_MESSAGES.too_large).toMatch(/4 MB/);
    expect(UPLOAD_MESSAGES.invoice_limit).toMatch(/200 invoices/);
    expect(UPLOAD_MESSAGES.storage_limit).toMatch(/200 MB/);
  });
});
