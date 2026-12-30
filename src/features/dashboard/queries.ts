import { canEditSettings } from "@/features/approvals/permissions";
import type { OrgRole } from "@/features/organizations/service";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { InvoiceDetail, InvoiceSummary } from "../invoices/service";
import { createDashboardRepo } from "./repo";
import { describeInvoice, loadDashboard, type DashboardReading } from "./service";

/** Spec 004 rule 13: an overdue invoice is highlighted for owners and admins. */
const viewer = (role: OrgRole) => ({ now: new Date(), seesOverdue: canEditSettings(role) });

/** The dashboard for a page of invoices already loaded: their readings and approval runs. Server Components only. */
export async function getDashboard(orgId: string, invoices: InvoiceSummary[], role: OrgRole) {
  const supabase = await createSupabaseServerClient();
  return loadDashboard({ orgId, invoices, ...viewer(role) }, { repo: createDashboardRepo(supabase) });
}

/**
 * Where one invoice stands, from its readings already loaded (newest first), and the open approval task if there is
 * one. Server Components only.
 */
export async function getInvoiceStanding(invoice: InvoiceDetail, readings: DashboardReading[], role: OrgRole) {
  const supabase = await createSupabaseServerClient();
  const [progress] = invoice.status === "uploaded" ? [] : await createDashboardRepo(supabase).listProgress(invoice.orgId, [invoice.id]);
  return { ...describeInvoice(invoice.status, readings, progress, viewer(role)), task: progress?.task ?? null };
}
