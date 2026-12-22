import { describe, expect, it } from "vitest";
import { canInviteRole, canManageInvitations } from "./permissions";

describe("canManageInvitations", () => {
  it("allows owners and admins only", () => {
    expect(canManageInvitations("owner")).toBe(true);
    expect(canManageInvitations("admin")).toBe(true);
    expect(canManageInvitations("approver")).toBe(false);
    expect(canManageInvitations("member")).toBe(false);
  });
});

describe("canInviteRole", () => {
  it("lets an owner invite any role", () => {
    for (const target of ["owner", "admin", "approver", "member"] as const) {
      expect(canInviteRole("owner", target), target).toBe(true);
    }
  });

  it("lets an admin invite below owner only", () => {
    expect(canInviteRole("admin", "owner")).toBe(false);
    for (const target of ["admin", "approver", "member"] as const) {
      expect(canInviteRole("admin", target), target).toBe(true);
    }
  });

  it("never lets an approver or member invite", () => {
    for (const actor of ["approver", "member"] as const) {
      for (const target of ["owner", "admin", "approver", "member"] as const) {
        expect(canInviteRole(actor, target), `${actor} -> ${target}`).toBe(false);
      }
    }
  });
});
