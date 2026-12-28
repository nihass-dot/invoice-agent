import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { InvoiceSummary } from "../invoices/service";
import { createDashboardRepo } from "./repo";
import { loadDashboard } from "./service";

/** The dashboard for a page of invoices already loaded: one extra read. Server Components only. */
export async function getDashboard(orgId: string, invoices: InvoiceSummary[]) {
  const supabase = await createSupabaseServerClient();
  return loadDashboard({ orgId, invoices, now: new Date() }, { repo: createDashboardRepo(supabase) });
}
