import type { OrgRole } from "@/features/organizations/service";

/** Spec 004 rule 8: who may approve or reject. `decide_approval` and `list_approval_tasks` check the same. */
export function canDecide(role: OrgRole): boolean {
  return role === "approver" || role === "admin" || role === "owner";
}

/** Rule 4: who may change how invoices are routed. `update_approval_settings` checks the same. */
export function canEditSettings(role: OrgRole): boolean {
  return role === "admin" || role === "owner";
}

export type ApprovalBlock = "own_invoice" | "missing_total" | "negative_total";

/** Why this person can only reject (rules 9 and 10), or null when they may approve. The database decides again. */
export function approvalBlock(input: {
  role: OrgRole;
  isUploader: boolean;
  totalMinor: number | null;
  currency: string | null;
}): ApprovalBlock | null {
  if (input.isUploader && input.role !== "owner") return "own_invoice";
  if (input.totalMinor === null || input.currency === null) return "missing_total";
  return input.totalMinor < 0 ? "negative_total" : null;
}
