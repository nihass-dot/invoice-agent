import { describe, expect, it } from "vitest";
import { createInvitationSchema, revokeInvitationSchema } from "./schema";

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
