import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/db/database.types";
import type { ExtractionQueryRepo, ExtractionRun } from "./service";

/** Reads (the history of an invoice). `list_extractions` releases stale runs first, so a stale one shows as failed. */
export function createExtractionQueryRepo(supabase: SupabaseClient<Database>): ExtractionQueryRepo {
  return {
    async list(invoiceId) {
      const { data, error } = await supabase.rpc("list_extractions", { invoice: invoiceId });
      if (error) throw new Error(`Could not load the readings: ${error.message}`);
      return data.map(
        (row): ExtractionRun => ({
          id: row.id,
          invoiceId: row.invoice_id,
          status: row.status,
          startedAt: row.started_at,
          finishedAt: row.finished_at,
          requestedBy: row.requested_by,
          recordedBy: row.recorded_by as ExtractionRun["recordedBy"],
          correctedFrom: row.corrected_from,
          errorCode: row.error_code,
          vendorName: row.vendor_name,
          invoiceNumber: row.invoice_number,
          invoiceDate: row.invoice_date,
          dueDate: row.due_date,
          currency: row.currency,
          totalMinor: row.total_minor,
          taxMinor: row.tax_minor,
          confidence: (row.confidence ?? {}) as Record<string, number>,
          overallConfidence: row.overall_confidence,
          problems: row.problems ?? [],
          model: row.model,
          promptVersion: row.prompt_version,
          provider: row.provider,
          inputTokens: row.input_tokens,
          outputTokens: row.output_tokens,
          durationMs: row.duration_ms,
          usedVision: row.used_vision,
        }),
      );
    },
  };
}
