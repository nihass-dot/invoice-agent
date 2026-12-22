import type { OrgRole } from "@/features/organizations/service";

/** Who may create and revoke invitations (spec 001 rule 7). RLS enforces the same rule. */
export function canManageInvitations(role: OrgRole): boolean {
  return role === "owner" || role === "admin";
}

/** Only an owner may invite an owner; an admin may invite any role below owner. */
export function canInviteRole(actor: OrgRole, target: OrgRole): boolean {
  if (!canManageInvitations(actor)) return false;
  return target !== "owner" || actor === "owner";
}
