import type { OrgRole } from "./service";

/** How roles are written on screen, everywhere. */
export const ROLE_LABELS: Record<OrgRole, string> = {
  owner: "Owner",
  admin: "Admin",
  approver: "Approver",
  member: "Member",
};
