import { describe, expect, it } from "vitest";
import type { OrgRole } from "@/features/organizations/service";
import { canChangeRole, canRemoveMember } from "./permissions";

const ROLES: OrgRole[] = ["owner", "admin", "approver", "member"];

describe("canChangeRole (spec 001 rule 7)", () => {
  it("lets an owner change anyone to any role", () => {
    for (const target of ROLES) for (const next of ROLES) {
      expect(canChangeRole("owner", target, next), `owner: ${target} -> ${next}`).toBe(true);
    }
  });

  it("lets an admin work below owner only: not on owners, not granting owner", () => {
    for (const target of ["admin", "approver", "member"] as const) {
      for (const next of ["admin", "approver", "member"] as const) {
        expect(canChangeRole("admin", target, next), `admin: ${target} -> ${next}`).toBe(true);
      }
      expect(canChangeRole("admin", target, "owner"), `admin: ${target} -> owner`).toBe(false);
    }
    for (const next of ROLES) {
      expect(canChangeRole("admin", "owner", next), `admin: owner -> ${next}`).toBe(false);
    }
  });

  it("never lets an approver or member change a role", () => {
    for (const actor of ["approver", "member"] as const) {
      for (const target of ROLES) for (const next of ROLES) {
        expect(canChangeRole(actor, target, next), `${actor}: ${target} -> ${next}`).toBe(false);
      }
    }
  });
});

describe("canRemoveMember", () => {
  it("lets anyone remove themselves (leave); the last-owner rule is enforced by the database", () => {
    for (const role of ROLES) expect(canRemoveMember(role, role, true), role).toBe(true);
  });

  it("lets an owner remove anyone", () => {
    for (const target of ROLES) expect(canRemoveMember("owner", target, false), target).toBe(true);
  });

  it("lets an admin remove non-owners only", () => {
    for (const target of ["admin", "approver", "member"] as const) {
      expect(canRemoveMember("admin", target, false), target).toBe(true);
    }
    expect(canRemoveMember("admin", "owner", false)).toBe(false);
  });

  it("never lets an approver or member remove someone else", () => {
    for (const actor of ["approver", "member"] as const) {
      for (const target of ROLES) expect(canRemoveMember(actor, target, false), `${actor} -> ${target}`).toBe(false);
    }
  });
});
