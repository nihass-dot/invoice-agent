import type { OrgRole } from "@/features/organizations/service";

/**
 * Spec 002 rule 1: every member can upload, list and download; only an owner or admin can delete an invoice.
 * `delete_invoice` enforces the same rule in the database (and answers `forbidden` to anyone else).
 */
export function canDeleteInvoice(role: OrgRole): boolean {
  return role === "owner" || role === "admin";
}
