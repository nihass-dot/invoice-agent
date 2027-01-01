// The steps of the approval workflow. The Temporal worker (task T5) calls them as ordinary functions, so there is no
// HTTP endpoint and no secret for one (ADR 0007). Each takes ids only, may be repeated without a second effect (the
// database sees to that), and throws only a StepError.
import { z } from "zod";
import { agentAnswerSchema, storedErrorCodeSchema, type StoredErrorCode } from "./answer.ts";
import { AGENT_FULL, type AgentClient, type AgentResult } from "./agent.ts";
import type { Answer, Db } from "./db.ts";
import { StepError } from "./errors.ts";

const refSchema = z.strictObject({ runId: z.guid(), invoiceId: z.guid() });
export type RunRef = z.infer<typeof refSchema>;

/** `tryAgain`: the provider was down or out of quota, so another step (with a new name) is worth it. */
export type Reading = { outcome: "succeeded" | "needs_review" } | { outcome: "failed"; code: string; tryAgain: boolean };

const TRY_AGAIN = new Set<string>(["provider_unavailable", "provider_quota"]);
const LIMITS = new Set(["invoice_run_limit", "daily_limit"]);

const failed = (code: string): Reading => ({ outcome: "failed", code, tryAgain: TRY_AGAIN.has(code) });

const KEPT_ANSWERS = 100;
// So that a backlog does not make the agent slow enough to time out on calls that are paid for.
const MAX_READINGS = 4;
// After the agent said that its minute is full, nobody asks it for this long.
const AGENT_FULL_MS = 20_000;

export function createActivities({ db, agent }: { db: Db; agent: AgentClient }) {
  // Answers that are paid for but not saved yet, by reading. A repeat of the step uses the answer instead of
  // asking the model again. Memory only: after a restart the model is asked once more.
  const unsaved = new Map<string, AgentResult>();
  const keep = (reading: string, reply: AgentResult) => {
    unsaved.set(reading, reply);
    if (unsaved.size > KEPT_ANSWERS) unsaved.delete(unsaved.keys().next().value!);
  };
  let readings = 0;
  let agentFullUntil = 0;
  const ids = (ref: RunRef) => {
    const parsed = refSchema.safeParse(ref);
    if (!parsed.success) throw new StepError("invalid_input", false);
    return { run: parsed.data.runId, invoice: parsed.data.invoiceId };
  };

  const steps = {
    startRun: async (ref: RunRef) => {
      const run = await db.call("wf_start_run", ids(ref));
      return { status: run.run_status, slaSeconds: run.sla_seconds };
    },

    /** What the database knows, the person's decision included. A signal is only a reason to look here. */
    runState: (ref: RunRef) => db.call("wf_run_state", ids(ref)),

    /**
     * One reading: start it, fetch the file, ask the agent, check the answer, store it. `step` names the attempt; the
     * same name again (after a crash) carries on with the same reading, or returns its result without a new one.
     */
    readInvoice: async (ref: RunRef, step: string): Promise<Reading> => {
      const run = ids(ref);
      let reading: Answer<"wf_start_extraction">;
      try {
        reading = await db.call("wf_start_extraction", { ...run, step });
      } catch (error) {
        if (!(error instanceof StepError) || !LIMITS.has(error.code)) throw error;
        await db.call("wf_note", { ...run, what: "extraction_failed", code: error.code });
        return failed(error.code);
      }
      const { extraction_id: extraction, extraction_status: status } = reading;
      if (status === "succeeded" || status === "needs_review") {
        unsaved.delete(extraction);
        return { outcome: status };
      }
      // Failed in an earlier try of this same step whose answer got lost. Why is not told here. It may have been the
      // provider, so another step is worth it: the workflow allows 3 in all, and the database limits them as well.
      if (status === "failed") return { outcome: "failed", code: "failed_before", tryAgain: true };

      const fail = async (code: StoredErrorCode, detail: string): Promise<Reading> => {
        try {
          await db.call("wf_fail_extraction", { ...run, extraction, code, detail });
        } catch (error) {
          if (!(error instanceof StepError) || error.code !== "already_finished") throw error;
          // Another try of this step was still going and stored a result. That one counts.
          const { extraction_status: stored } = await db.call("wf_start_extraction", { ...run, step });
          if (stored === "succeeded" || stored === "needs_review") return { outcome: stored };
        }
        return failed(code);
      };

      let reply = unsaved.get(extraction);
      if (!reply) {
        const bytes = await db.downloadInvoice({ orgId: reading.org_id, invoiceId: run.invoice });
        if (!bytes) return fail("internal_error", "download_failed");
        if (bytes.byteLength !== reading.size_bytes) return fail("file_mismatch", "size");
        try {
          reply = await agent.extract({ bytes, sha256: reading.content_sha256, contentType: reading.content_type, requestId: extraction });
        } catch {
          reply = { ok: false, code: "provider_unavailable" };
        }
        if (reply.ok) keep(extraction, reply);
      }
      if (!reply.ok && reply.code === AGENT_FULL) {
        // Not a failed reading, only one that waits: a backlog must not use up the invoice's attempts. The same step, tried
        // again, carries on with this reading.
        agentFullUntil = Date.now() + AGENT_FULL_MS;
        throw new StepError("reader_busy", true);
      }
      if (!reply.ok) {
        // A wrong or just-changed token is our setup, not this file: like an outage, it does not use up
        // one of the invoice's readings.
        const known = storedErrorCodeSchema.safeParse(reply.code === "unauthorized" ? "provider_unavailable" : reply.code);
        return fail(known.success ? known.data : "internal_error", "agent");
      }
      const answer = agentAnswerSchema.safeParse(reply.body);
      // Not even a field name goes into the detail: the answer is shaped by the invoice's text.
      if (!answer.success) return fail("invalid_answer", "shape");

      const { fields, confidence, overall_confidence, problems, provenance } = answer.data;
      try {
        await db.call("wf_record_extraction", {
          ...run,
          extraction,
          extracted_vendor_name: fields.vendor_name,
          extracted_invoice_number: fields.invoice_number,
          extracted_invoice_date: fields.invoice_date,
          extracted_due_date: fields.due_date,
          extracted_currency: fields.currency,
          extracted_total_minor: fields.total_minor,
          extracted_tax_minor: fields.tax_minor,
          field_confidence: confidence,
          result_confidence: overall_confidence,
          result_problems: problems,
          used_model: provenance.model,
          used_prompt_version: provenance.prompt_version,
          used_provider: provenance.provider,
          tokens_in: provenance.input_tokens,
          tokens_out: provenance.output_tokens,
          took_ms: provenance.duration_ms,
          vision: provenance.used_vision,
        });
      } catch (error) {
        if (error instanceof StepError && error.code === "invalid_result") return fail("invalid_answer", "invalid_result");
        if (error instanceof StepError && error.code === "already_finished") return fail("timed_out", "late");
        throw error;
      }
      unsaved.delete(extraction);
      return { outcome: problems.length > 0 ? "needs_review" : "succeeded" };
    },

    /** For a reading that never got its turn because another one kept running. */
    noteBusy: (ref: RunRef) => db.call("wf_note", { ...ids(ref), what: "extraction_failed", code: "run_in_progress" }),

    evaluateRules: (ref: RunRef) => db.call("wf_evaluate_rules", ids(ref)),

    /** Null when there is no amount to write. */
    hold: (ref: RunRef) => db.call("wf_ledger", { ...ids(ref), entry_kind: "hold" }),
    post: (ref: RunRef) => db.call("wf_ledger", { ...ids(ref), entry_kind: "post" }),
    release: (ref: RunRef) => db.call("wf_ledger", { ...ids(ref), entry_kind: "release" }),

    /** `slaSeconds` can only shorten the organization's own time (tests and demos). */
    createTask: async (ref: RunRef, slaSeconds?: number) => {
      const task = await db.call("wf_create_task", slaSeconds === undefined ? ids(ref) : { ...ids(ref), sla: slaSeconds });
      return { taskId: task.task_id, dueSoonAt: task.due_soon_at, dueAt: task.due_at, expiresAt: task.expires_at };
    },
    noteDueSoon: (ref: RunRef) => db.call("wf_note", { ...ids(ref), what: "due_soon" }),
    escalate: (ref: RunRef) => db.call("wf_escalate", ids(ref)),
    expire: (ref: RunRef) => db.call("wf_expire", ids(ref)),

    finish: (ref: RunRef, ending: "approved" | "rejected" | "expired") => db.call("wf_finalize", { ...ids(ref), ending }),
    /**
     * Undoes a run that cannot go on. `failed` is one call: the database also closes the task and a running reading, and gives
     * back what is in the ledger. Whatever goes wrong here is worth another try, or the run would stay open for ever.
     */
    cleanUp: async (ref: RunRef, why: "finalize_failed" | "internal_error") => {
      const run = ids(ref);
      try {
        const { outcome, task_status: task } = await db.call("wf_run_state", run);
        if (outcome) return outcome; // it had ended, and only the answer got lost
        if (task === "rejected") {
          // A person's no is final, so it is carried out.
          await db.call("wf_ledger", { ...run, entry_kind: "release" });
          return await db.call("wf_finalize", { ...run, ending: "rejected" });
        }
        return await db.call("wf_finalize", { ...run, ending: "failed", why });
      } catch (error) {
        const code = error instanceof StepError ? error.code : "internal_error";
        throw new StepError(code, code !== "not_found"); // the run was deleted, with its organization
      }
    },
  };

  return {
    ...steps,
    /** `steps.readInvoice`, but only `MAX_READINGS` at a time, and not while the agent's minute is full. The engine tries a refused one again a little later. */
    readInvoice: async (ref: RunRef, step: string): Promise<Reading> => {
      if (readings >= MAX_READINGS || Date.now() < agentFullUntil) throw new StepError("reader_busy", true);
      readings++;
      try {
        return await steps.readInvoice(ref, step);
      } finally {
        readings--;
      }
    },
  };
}

export type Activities = ReturnType<typeof createActivities>;
