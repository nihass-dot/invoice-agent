import { describe, expect, it } from "vitest";
import { signInSchema } from "./schema";

describe("signInSchema", () => {
  it("trims and lowercases the email", () => {
    const result = signInSchema.parse({ email: "  Alice@Example.COM " });
    expect(result.email).toBe("alice@example.com");
  });

  it.each(["", "   ", "not-an-email", "a@b", "@example.com", "a b@example.com"])(
    "rejects %j",
    (email) => {
      expect(signInSchema.safeParse({ email }).success).toBe(false);
    },
  );

  it("rejects non-string input", () => {
    expect(signInSchema.safeParse({ email: null }).success).toBe(false);
    expect(signInSchema.safeParse({}).success).toBe(false);
  });

  it("rejects overlong emails", () => {
    const long = `${"a".repeat(250)}@example.com`;
    expect(signInSchema.safeParse({ email: long }).success).toBe(false);
  });
});
