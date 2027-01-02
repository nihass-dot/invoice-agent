import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/db/database.types";
import type { ApprovalRepo } from "./service";

/** The generated types mark every argument as non-null, but the functions take null for "nothing was read" or "not stated". */
const orNull = <T>(value: T | null): T => value as T;

const refusal = (error: { message: string; details?: string | null } | null) => ({
  error: error ? { message: error.message, detail: error.details ?? undefined } : null,
});

/** The only place in the approvals feature that talks to Supabase. Every call runs as the signed-in person. */
export function createApprovalRepo(supabase: SupabaseClient<Database>): ApprovalRepo {
  /** Which of these values are a person's correction. */
  async function correctionsAmong(orgId: string, extractionIds: string[]): Promise<Set<string | null>> {
    if (extractionIds.length === 0) return new Set();
    const { data, error } = await supabase
      .from("invoice_extractions")
      .select("id")
      .eq("org_id", orgId)
      .eq("recorded_by", "person")
      .in("id", extractionIds);
    if (error) throw new Error(`Could not load the approvals: ${error.message}`);
    return new Set(data.map((row) => row.id));
  }

  return {
    async listTasks(orgId, page) {
      const { data, error } = await supabase.rpc("list_approval_tasks", { org: orgId, page_number: page });
      if (error) throw new Error(`Could not load the approvals: ${error.message}`);
      const shown = data.map((row) => row.extraction_id).filter((id) => id !== null);
      const corrected = await correctionsAmong(orgId, shown);
      return {
        total: data[0]?.total_count ?? 0,
        rows: data.map((row) => ({
          taskId: row.task_id,
          invoiceId: row.invoice_id,
          fileName: row.file_name,
          vendorName: row.vendor_name,
          totalMinor: row.total_minor,
          currency: row.currency,
          corrected: corrected.has(row.extraction_id),
          uploaderEmail: row.uploader_email,
          createdAt: row.created_at,
          dueAt: row.due_at,
          escalatedAt: row.escalated_at,
        })),
      };
    },

    async findTask(orgId, taskId) {
      const { data: task, error } = await supabase
        .from("approval_tasks")
        .select("id, run_id, invoice_id, extraction_id, status, created_at, due_at, expires_at, escalated_at")
        .eq("org_id", orgId)
        .eq("id", taskId)
        .maybeSingle();
      if (error) throw new Error(`Could not load the approval: ${error.message}`);
      if (!task) return null;
      const [run, decision] = await Promise.all([
        supabase.from("approval_runs").select("rules_reasons").eq("id", task.run_id).maybeSingle(),
        supabase.from("approval_decisions").select("reason, created_at, self_approved").eq("task_id", task.id).maybeSingle(),
      ]);
      const failed = run.error ?? decision.error;
      if (failed) throw new Error(`Could not load the approval: ${failed.message}`);
      return {
        id: task.id,
        invoiceId: task.invoice_id,
        extractionId: task.extraction_id,
        status: task.status,
        createdAt: task.created_at,
        dueAt: task.due_at,
        expiresAt: task.expires_at,
        escalatedAt: task.escalated_at,
        reasons: run.data?.rules_reasons ?? [],
        decision: decision.data && {
          reason: decision.data.reason,
          decidedAt: decision.data.created_at,
          selfApproved: decision.data.self_approved,
        },
      };
    },

    async decide({ taskId, extractionId, decision, reason }) {
      const { error } = await supabase.rpc("decide_approval", { task: taskId, decision, reason, extraction: orNull(extractionId) });
      return refusal(error);
    },

    async correct({ taskId, extractionId, values }) {
      const { data, error } = await supabase.rpc("correct_invoice_values", {
        task: taskId,
        extraction: orNull(extractionId),
        new_vendor_name: orNull(values.vendorName),
        new_invoice_number: orNull(values.invoiceNumber),
        new_invoice_date: orNull(values.invoiceDate),
        new_due_date: orNull(values.dueDate),
        new_currency: orNull(values.currency),
        new_total_minor: orNull(values.totalMinor),
        new_tax_minor: orNull(values.taxMinor),
      });
      return { id: data, ...refusal(error) };
    },

    async getSettings(orgId) {
      const { data, error } = await supabase.rpc("get_approval_settings", { org: orgId });
      const row = data?.[0];
      if (error || !row) throw new Error(`Could not load the approval settings: ${error?.message ?? "no result"}`);
      return {
        enabled: row.auto_approve_enabled,
        maxMinor: row.auto_approve_max_minor,
        dailyMaxMinor: row.auto_approve_daily_max_minor,
        currency: row.currency,
        minConfidence: row.min_confidence,
        slaHours: row.sla_hours,
      };
    },

    async saveSettings(orgId, settings) {
      const { error } = await supabase.rpc("update_approval_settings", {
        org: orgId,
        new_auto_approve_enabled: settings.enabled,
        new_auto_approve_max_minor: settings.maxMinor,
        new_auto_approve_daily_max_minor: settings.dailyMaxMinor,
        new_min_confidence: settings.minConfidence,
        new_currency: settings.currency,
        new_sla_hours: settings.slaHours,
      });
      return refusal(error);
    },

    async listTimeline(invoiceId) {
      const { data, error } = await supabase.rpc("list_timeline", { invoice: invoiceId });
      if (error) throw new Error(`Could not load the timeline: ${error.message}`);
      return data.map((row) => ({
        id: row.entry_id,
        run: row.run_number,
        event: row.event,
        actorType: row.actor_type,
        actorEmail: row.actor_email,
        detail: row.detail,
        note: row.note,
        at: row.created_at,
      }));
    },

    async reopen(invoiceId, reason) {
      const { error } = await supabase.rpc("reopen_invoice", { invoice: invoiceId, reason });
      return refusal(error);
    },

    async requestReading(invoiceId) {
      const { data, error } = await supabase.rpc("request_reextraction", { invoice: invoiceId });
      return { asked: data === true, ...refusal(error) };
    },
  };
}
