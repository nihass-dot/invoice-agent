import { afterEach, describe, expect, it, vi } from "vitest";
import { logEvent, safeLogValue } from "./log";

afterEach(() => vi.restoreAllMocks());

describe("logEvent", () => {
  it("writes one JSON line with the event and the safe fields", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    logEvent("download_link_failed", { stage: "sign", invoice: "22222222-2222-4222-8222-222222222222" });
    expect(write).toHaveBeenCalledTimes(1);
    const line = JSON.parse(String(write.mock.calls[0][0]));
    expect(line).toMatchObject({ event: "download_link_failed", stage: "sign", invoice: "22222222-2222-4222-8222-222222222222" });
  });

  it("never writes a link, a token or free text", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    logEvent("download_link_failed", {
      url: "http://127.0.0.1:54321/storage/v1/object/sign/invoices/a/b?token=eyJhbGciOi",
      token: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig/with+slash",
      note: "something went wrong here",
    });
    const text = String(write.mock.calls[0][0]);
    expect(text).not.toMatch(/http|token=|eyJ|sig\/|went wrong/);
    expect(JSON.parse(text)).toMatchObject({ url: "[dropped]", token: "[dropped]", note: "[dropped]" });
  });

  it("never throws, even if stderr does", () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => {
      throw new Error("closed");
    });
    expect(() => logEvent("download_link_failed")).not.toThrow();
  });
});

describe("safeLogValue", () => {
  it("keeps ids, code words, numbers and booleans", () => {
    expect(safeLogValue("not_found")).toBe("not_found");
    expect(safeLogValue(503)).toBe(503);
    expect(safeLogValue(true)).toBe(true);
    expect(safeLogValue(Number.NaN)).toBe("[dropped]");
    expect(safeLogValue("a".repeat(65))).toBe("[dropped]");
  });
});
