import { describe, expect, it } from "vitest";
import { DELETE_MESSAGES, duplicateMessage, UPLOAD_MESSAGES } from "./messages";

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
    expect(UPLOAD_MESSAGES.invoice_limit).toMatch(/1st of next month/);
    expect(UPLOAD_MESSAGES.storage_limit).toMatch(/200 MB/);
  });
});

describe("duplicateMessage", () => {
  it("says who uploaded the first copy and when, as plain text", () => {
    expect(duplicateMessage({ uploaderEmail: "ann@example.com", uploadedAt: "2026-03-01T10:30:00Z" })).toBe(
      "This file was already uploaded by ann@example.com on 1 Mar 2026, 10:30 UTC.",
    );
  });
  it("copes with a former member and with an unknown first copy", () => {
    expect(duplicateMessage({ uploaderEmail: null, uploadedAt: "2026-03-01T10:30:00Z" })).toMatch(/a former member/);
    expect(duplicateMessage(null)).toBe(UPLOAD_MESSAGES.duplicate);
  });
});

describe("delete messages", () => {
  it("has a distinct plain-words message for every failure", () => {
    const messages = Object.values(DELETE_MESSAGES);
    expect(new Set(messages).size).toBe(messages.length);
    for (const message of messages) expect(message).not.toMatch(/[a-z]+_[a-z]+/);
  });
});
