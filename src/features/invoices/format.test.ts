import { describe, expect, it } from "vitest";
import { contentTypeLabel, formatBytes, formatUploadedAt } from "./format";

describe("formatBytes", () => {
  it.each([
    [1, "1 B"],
    [1023, "1023 B"],
    [1024, "1.0 KB"],
    [1536, "1.5 KB"],
    [1024 * 1023, "1023.0 KB"],
    [1024 * 1024 - 52, "1023.9 KB"], // 1023.949... KB still rounds down
    [1024 * 1024 - 51, "1.0 MB"], // 1023.950... KB would round to 1024.0 KB: shown in MB instead
    [1024 * 1024 - 1, "1.0 MB"], // issue #20: never "1024.0 KB"
    [1024 * 1024, "1.0 MB"],
    [4 * 1024 * 1024, "4.0 MB"],
  ])("%i bytes is %s", (bytes, text) => expect(formatBytes(bytes)).toBe(text));
});

describe("formatUploadedAt", () => {
  it("is the same in every time zone: UTC, with the zone named", () => {
    expect(formatUploadedAt("2026-03-01T10:30:00+00:00")).toBe("1 Mar 2026, 10:30 UTC");
    expect(formatUploadedAt("2026-03-01T23:59:00-05:00")).toBe("2 Mar 2026, 04:59 UTC");
  });
  it("does not throw on an unreadable date", () => {
    expect(formatUploadedAt("not a date")).toBe("unknown time");
  });
});

describe("contentTypeLabel", () => {
  it("names the three accepted types and shows anything else as unknown", () => {
    expect(contentTypeLabel("application/pdf")).toBe("PDF");
    expect(contentTypeLabel("image/png")).toBe("PNG");
    expect(contentTypeLabel("image/jpeg")).toBe("JPEG");
    expect(contentTypeLabel("text/html")).toBe("Unknown");
  });
});
