import type { OrgRole } from "@/features/organizations/service";

/** Spec 004 rule 8: who may approve or reject. `decide_approval` and `list_approval_tasks` check the same. */
export function canDecide(role: OrgRole): boolean {
  return role === "approver" || role === "admin" || role === "owner";
}

/** Rule 4: who may change how invoices are routed. `update_approval_settings` checks the same. */
export function canEditSettings(role: OrgRole): boolean {
  return role === "admin" || role === "owner";
}

/**
 * Who may correct the values of a waiting invoice: who may approve this one. Somebody who may not approve their own upload
 * may not change its amount either. `correct_invoice_values` checks the same.
 */
export function canCorrect(input: { role: OrgRole; isUploader: boolean }): boolean {
  return canDecide(input.role) && (!input.isUploader || input.role === "owner");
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

/**
 * Rule 13: who may open a finished invoice again, once. One that needs attention: owner or admin. A rejected one: only
 * an owner. `reopen_invoice` checks the same.
 */
export function canReopen(input: { role: OrgRole; status: string; reopened: boolean }): boolean {
  if (input.reopened) return false;
  if (input.status === "needs_attention") return input.role === "owner" || input.role === "admin";
  return input.status === "rejected" && input.role === "owner";
}
