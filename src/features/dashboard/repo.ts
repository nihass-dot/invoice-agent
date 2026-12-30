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

    async listProgress(orgId, invoiceIds) {
      const [runs, tasks] = await Promise.all([
        supabase
          .from("approval_runs")
          .select("id, invoice_id, status, outcome")
          .eq("org_id", orgId)
          .in("invoice_id", invoiceIds)
          .order("n", { ascending: false }),
        supabase
          .from("approval_tasks")
          .select("id, run_id, due_at, escalated_at")
          .eq("org_id", orgId)
          .in("invoice_id", invoiceIds)
          .eq("status", "pending"),
      ]);
      const failed = runs.error ?? tasks.error;
      if (failed) throw new Error(`Could not load the approvals: ${failed.message}`);
      const newest = new Map<string, NonNullable<typeof runs.data>[number]>();
      for (const run of runs.data ?? []) if (!newest.has(run.invoice_id)) newest.set(run.invoice_id, run);
      return [...newest.values()].map((run) => {
        const task = tasks.data?.find((open) => open.run_id === run.id);
        return {
          invoiceId: run.invoice_id,
          runStatus: run.status,
          outcome: run.outcome,
          task: task ? { id: task.id, dueAt: task.due_at, escalatedAt: task.escalated_at } : null,
        };
      });
    },
  };
}
