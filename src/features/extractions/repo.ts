import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/db/database.types";
import type { AgentAnswer } from "./schema";
import type { ExtractionQueryRepo, ExtractionRepo, ExtractionRun } from "./service";

const BUCKET = "invoices";

/** The generated types mark every argument as required and non-null, but these functions take null for "not found". */
const orNull = <T>(value: T | null): T => value as T;

/** The only place in the extractions feature that talks to Supabase (database functions and Storage). */
export function createExtractionRepo(supabase: SupabaseClient<Database>): ExtractionRepo {
  return {
    async start(invoiceId) {
      const { data, error } = await supabase.rpc("start_extraction", { invoice: invoiceId });
      // The database reports its rule as the error message (a stable code). On `run_in_progress` its detail is the
      // id of the run that is still going; the service checks that it is an id before using it.
      if (error) return error.details ? { ok: false, code: error.message, runningId: error.details } : { ok: false, code: error.message };
      const row = data?.[0];
      if (!row) return { ok: false, code: "no_result" };
      return {
        ok: true,
        run: {
          runId: row.run_id,
          orgId: row.org_id,
          sha256: row.content_sha256,
          contentType: row.content_type,
          sizeBytes: row.size_bytes,
          path: row.storage_path,
        },
      };
    },

    async download(path) {
      const { data, error } = await supabase.storage.from(BUCKET).download(path);
      if (error || !data) return null;
      return new Uint8Array(await data.arrayBuffer());
    },

    async record(runId: string, answer: AgentAnswer) {
      const { fields, provenance } = answer;
      const { error } = await supabase.rpc("record_extraction", {
        run: runId,
        extracted_vendor_name: orNull(fields.vendor_name),
        extracted_invoice_number: orNull(fields.invoice_number),
        extracted_invoice_date: orNull(fields.invoice_date),
        extracted_due_date: orNull(fields.due_date),
        extracted_currency: orNull(fields.currency),
        extracted_total_minor: orNull(fields.total_minor),
        extracted_tax_minor: orNull(fields.tax_minor),
        field_confidence: answer.confidence,
        result_confidence: answer.overall_confidence,
        result_problems: answer.problems,
        used_model: provenance.model,
        used_prompt_version: provenance.prompt_version,
        used_provider: provenance.provider,
        tokens_in: provenance.input_tokens,
        tokens_out: provenance.output_tokens,
        took_ms: provenance.duration_ms,
        vision: provenance.used_vision,
      });
      return { error: error ? { message: error.message } : null };
    },

    async fail(runId, code, detail) {
      const { error } = await supabase.rpc("fail_extraction", { run: runId, code, detail });
      return { error: error ? { message: error.message } : null };
    },

    async refreshSession() {
      try {
        await supabase.auth.getUser(); // asks the auth server, and renews the cookie session if it is due
      } catch {
        // The calls that follow report the real problem.
      }
    },
  };
}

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
