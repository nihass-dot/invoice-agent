import { describe, expect, it } from "vitest";
import { acceptInvitationSchema, createInvitationSchema, revokeInvitationSchema } from "./schema";
import { generateInvitationToken } from "./token";

const orgId = "11111111-1111-4111-8111-111111111111";

describe("createInvitationSchema", () => {
  it("normalizes the email and accepts every role", () => {
    for (const role of ["owner", "admin", "approver", "member"]) {
      const parsed = createInvitationSchema.parse({ orgId, email: "  New@Example.COM ", role });
      expect(parsed).toEqual({ orgId, email: "new@example.com", role });
    }
  });

  it("rejects bad emails, unknown roles and bad ids", () => {
    const base = { orgId, email: "a@example.com", role: "member" };
    for (const bad of [
      { email: "" },
      { email: "not-an-email" },
      { email: "a@b" },
      { email: `${"a".repeat(250)}@example.com` },
      { role: "superuser" },
      { role: undefined },
      { orgId: "not-a-uuid" },
      { orgId: undefined },
    ]) {
      expect(createInvitationSchema.safeParse({ ...base, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("revokeInvitationSchema", () => {
  it("needs a UUID invitation id", () => {
    expect(revokeInvitationSchema.safeParse({ invitationId: orgId }).success).toBe(true);
    expect(revokeInvitationSchema.safeParse({ invitationId: "x" }).success).toBe(false);
    expect(revokeInvitationSchema.safeParse({}).success).toBe(false);
  });
});

describe("acceptInvitationSchema", () => {
  it("accepts the tokens this app generates", () => {
    for (let i = 0; i < 50; i++) {
      expect(acceptInvitationSchema.safeParse({ token: generateInvitationToken() }).success).toBe(true);
    }
  });

  it("rejects anything that cannot be a token, so odd URL text never reaches the database", () => {
    for (const token of ["", "short", "a".repeat(31), "a".repeat(129), `${"a".repeat(40)}!`, `${"a".repeat(40)} x`, `${"a".repeat(40)}/..`, "%2e".repeat(20), undefined, null, 42]) {
      expect(acceptInvitationSchema.safeParse({ token }).success, String(token)).toBe(false);
    }
  });
});
