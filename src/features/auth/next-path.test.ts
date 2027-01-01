import { describe, expect, it } from "vitest";
import { DEFAULT_AFTER_SIGN_IN, nextPathFromCallback, safeNextPath } from "./next-path";

describe("safeNextPath", () => {
  it("keeps ordinary same-site paths, including query strings", () => {
    expect(safeNextPath("/acme/invoices")).toBe("/acme/invoices");
    expect(safeNextPath("/acme/invoices?status=open&page=2")).toBe(
      "/acme/invoices?status=open&page=2",
    );
    expect(safeNextPath("/")).toBe("/");
  });

  it("drops the hash fragment", () => {
    expect(safeNextPath("/acme#section")).toBe("/acme");
  });

  it("falls back for missing or non-string values", () => {
    expect(safeNextPath(undefined)).toBe(DEFAULT_AFTER_SIGN_IN);
    expect(safeNextPath(null)).toBe(DEFAULT_AFTER_SIGN_IN);
    expect(safeNextPath("")).toBe(DEFAULT_AFTER_SIGN_IN);
    expect(safeNextPath(42)).toBe(DEFAULT_AFTER_SIGN_IN);
    expect(safeNextPath(["/acme"])).toBe(DEFAULT_AFTER_SIGN_IN);
  });

  it("uses a custom fallback when given one", () => {
    expect(safeNextPath("https://evil.example", "/home")).toBe("/home");
  });

  describe("rejects open-redirect attempts", () => {
    const hostile = [
      "https://evil.example",
      "http://evil.example/path",
      "//evil.example",
      "///evil.example",
      "/\\evil.example",
      "\\\\evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "/\r/evil.example",
      "/.//evil.example",
      "/a/..//evil.example",
      "javascript:alert(1)",
      "data:text/html,hi",
      "evil.example/path",
      "acme/invoices",
      " /acme",
      "/acme\u0000",
    ];

    it.each(hostile)("rejects %j", (value) => {
      expect(safeNextPath(value)).toBe(DEFAULT_AFTER_SIGN_IN);
    });

    it("never returns a value that browsers could read as another origin", () => {
      for (const value of hostile) {
        const result = safeNextPath(value);
        expect(result.startsWith("/")).toBe(true);
        expect(result.startsWith("//")).toBe(false);
      }
    });
  });

  it("rejects pages that would create a sign-in loop", () => {
    expect(safeNextPath("/sign-in")).toBe(DEFAULT_AFTER_SIGN_IN);
    expect(safeNextPath("/sign-in?next=/acme")).toBe(DEFAULT_AFTER_SIGN_IN);
    expect(safeNextPath("/auth/callback?code=x")).toBe(DEFAULT_AFTER_SIGN_IN);
  });

  it("rejects absurdly long values", () => {
    expect(safeNextPath(`/${"a".repeat(3000)}`)).toBe(DEFAULT_AFTER_SIGN_IN);
  });

  it("normalizes dot segments but stays on site", () => {
    expect(safeNextPath("/acme/../billing")).toBe("/billing");
  });
});

describe("nextPathFromCallback", () => {
  const callback = (next: string) => `http://localhost:3000/auth/callback?next=${encodeURIComponent(next)}`;

  it("keeps the page the person asked for, with its own query", () => {
    expect(nextPathFromCallback(callback("/acme/invoices?page=2"))).toBe("/acme/invoices?page=2");
  });

  it("never leads off this site, whatever address it is given", () => {
    for (const raw of [callback("https://evil.example"), callback("//evil.example"), "https://evil.example/x", "http://[", "", undefined, ["/a"]]) {
      expect(nextPathFromCallback(raw)).toBe(DEFAULT_AFTER_SIGN_IN);
    }
    expect(nextPathFromCallback("https://evil.example/?next=%2Facme")).toBe("/acme");
  });
});
