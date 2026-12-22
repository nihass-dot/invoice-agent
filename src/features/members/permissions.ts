import type { OrgRole } from "@/features/organizations/service";

/**
 * Spec 001 rule 7. Owners can change any role. Admins can change roles below owner and can never
 * grant owner. Approvers and members cannot change roles. RLS enforces the same rules in the
 * database; the last-owner trigger protects the final owner.
 */
export function canChangeRole(actor: OrgRole, targetCurrent: OrgRole, next: OrgRole): boolean {
  if (actor === "owner") return true;
  if (actor === "admin") return targetCurrent !== "owner" && next !== "owner";
  return false;
}

/**
 * Anyone may remove themselves (leave). Owners may remove anyone; admins may remove anyone who is
 * not an owner. The database refuses to remove the last owner.
 */
export function canRemoveMember(actor: OrgRole, target: OrgRole, isSelf: boolean): boolean {
  if (isSelf) return true;
  if (actor === "owner") return true;
  if (actor === "admin") return target !== "owner";
  return false;
}
