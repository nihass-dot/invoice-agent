import { describe, expect, it } from "vitest";
import { isPublicPath } from "./paths";

describe("isPublicPath", () => {
  it.each(["/", "/sign-in", "/auth/callback", "/invite/abc123", "/invite"])(
    "allows %s without a session",
    (path) => {
      expect(isPublicPath(path)).toBe(true);
    },
  );

  it.each([
    "/acme/invoices",
    "/onboarding",
    "/api/anything",
    "/settings",
    "/sign-in-not-really",
    "/authentic",
    "/invited",
    "/Sign-In",
    "//sign-in",
    "/%73ign-in",
  ])("requires a session for %s (deny by default)", (path) => {
    expect(isPublicPath(path)).toBe(false);
  });
});
