import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/db/database.types";
import type { DashboardRepo } from "./service";

/** The only place in the dashboard feature that talks to Supabase. */
export function createDashboardRepo(supabase: SupabaseClient<Database>): DashboardRepo {
  return {
    async listReadings(orgId, invoiceIds) {
      const { data, error } = await supabase
        .from("invoice_extractions")
        .select("invoice_id, status, started_at, error_code, problems")
        .eq("org_id", orgId)
        .in("invoice_id", invoiceIds)
        .order("started_at", { ascending: false });
      if (error) throw new Error(`Could not load the readings: ${error.message}`);
      return data.map((row) => ({
        invoiceId: row.invoice_id,
        status: row.status,
        startedAt: row.started_at,
        errorCode: row.error_code,
        problems: row.problems ?? [],
      }));
    },
  };
}
