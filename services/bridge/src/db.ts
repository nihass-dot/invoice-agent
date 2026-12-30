// The only file that holds the Supabase client, and with it the service-role key. The key can do anything and the
// database cannot narrow it, so this wrapper does (ADR 0007): the functions listed here, one invoice file, nothing else.
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "../../../src/lib/db/database.types.ts";
import { StepError } from "./errors.ts";

const BUCKET = "invoices";
const TIMEOUT_MS = 10_000;

const id = z.guid();
const time = z.iso.datetime({ offset: true });
const taskStatus = z.enum(["pending", "approved", "rejected", "expired"]);
const runStatus = z.enum(["pending_start", "running", "awaiting_human", "completed", "needs_attention"]);
const decision = z.enum(["approved", "rejected"]);
const rulesDecision = z.enum(["auto_approve", "needs_human"]);
const nothing = z.unknown().transform(() => undefined);
const oneRow = <T extends z.ZodType>(row: T) => z.tuple([row]).transform(([only]) => only);

/** The allowlist, and what each function may answer. A name that is not here is refused before anything is sent. */
const FUNCTIONS = {
  wf_claim_outbox: z.array(
    z.object({
      outbox_id: id,
      kind: z.enum(["start_run", "signal_decision", "re_extract"]),
      org_id: id,
      run_id: id,
      invoice_id: id,
      workflow_id: z.string().min(1),
      decision_id: id.nullable(),
      attempts: z.number().int(),
    }),
  ),
  wf_mark_delivered: nothing,
  wf_start_run: oneRow(z.object({ run_status: runStatus, sla_seconds: z.number().int().positive() })),
  wf_run_state: oneRow(
    z.object({
      run_status: runStatus,
      outcome: z.enum(["approved_auto", "approved", "rejected", "expired", "failed"]).nullable(),
      rules_decision: rulesDecision.nullable(),
      task_id: id.nullable(),
      task_status: taskStatus.nullable(),
      due_at: time.nullable(),
      expires_at: time.nullable(),
      decision_id: id.nullable(),
      decision: decision.nullable(),
    }),
  ),
  wf_start_extraction: oneRow(
    z.object({
      extraction_id: id,
      extraction_status: z.enum(["running", "succeeded", "needs_review", "failed"]),
      org_id: id,
      content_sha256: z.string().regex(/^[0-9a-f]{64}$/),
      content_type: z.enum(["application/pdf", "image/png", "image/jpeg"]),
      size_bytes: z.number().int().positive(),
    }),
  ),
  wf_record_extraction: nothing,
  wf_fail_extraction: nothing,
  wf_evaluate_rules: oneRow(z.object({ decision: rulesDecision, reasons: z.array(z.string().regex(/^[a-z_]+$/)) })),
  wf_create_task: oneRow(z.object({ task_id: id, due_soon_at: time, due_at: time, expires_at: time })),
  wf_escalate: taskStatus,
  wf_expire: taskStatus,
  wf_ledger: id.nullable(),
  wf_finalize: z.enum(["approved_auto", "approved", "rejected", "expired", "failed"]),
  wf_note: nothing,
} satisfies Partial<Record<keyof Database["public"]["Functions"], z.ZodType>>;

export type FunctionName = keyof typeof FUNCTIONS;
export const FUNCTION_NAMES = Object.keys(FUNCTIONS) as FunctionName[];

type Args<N extends FunctionName> = Database["public"]["Functions"][N]["Args"];
// The generated types do not say that a function's argument may be null; these may (a value the agent did not find).
type NullableArgs<A> = { [K in keyof A]: K extends `extracted_${string}` ? A[K] | null : A[K] };
export type Answer<N extends FunctionName> = z.output<(typeof FUNCTIONS)[N]>;

export interface Db {
  /** Calls one allowlisted function. Throws a StepError with the database's own code, or `unavailable`. */
  call<N extends FunctionName>(name: N, args: NullableArgs<Args<N>>): Promise<Answer<N>>;
  /** One invoice's file, or null when it is not there. The address is built here from the two ids. */
  downloadInvoice(file: { orgId: string; invoiceId: string }): Promise<Uint8Array | null>;
}

/** The database says "not now" with these; the same call can work later. */
const TRY_LATER = new Set(["run_in_progress", "not_due"]);

function asStepError(error: { code?: string; message?: string }): StepError {
  if (error.code === "P0001" && /^[a-z][a-z_]{0,49}$/.test(error.message ?? "")) {
    return new StepError(error.message!, TRY_LATER.has(error.message!));
  }
  // A wrong key, a missing function or a missing right: trying again does not help.
  if (/^(PGRST|42)/.test(error.code ?? "")) return new StepError("misconfigured", false);
  return new StepError("unavailable", true);
}

export function createDb(config: { url: string; serviceRoleKey: string; fetch?: typeof fetch; timeoutMs?: number }): Db {
  const send = config.fetch ?? fetch;
  const supabase = createClient<Database>(config.url, config.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      // Every request ends, and the key is never carried to another address by a redirect.
      fetch: (input, init) => send(input, { ...init, redirect: "error", signal: AbortSignal.timeout(config.timeoutMs ?? TIMEOUT_MS) }),
    },
  });

  return {
    async call(name, args) {
      if (!Object.hasOwn(FUNCTIONS, name)) throw new StepError("not_allowed", false);
      let reply: { data: unknown; error: { code?: string; message?: string } | null };
      try {
        reply = await supabase.rpc(name, args as never);
      } catch {
        throw new StepError("unavailable", true);
      }
      if (reply.error) throw asStepError(reply.error);
      const answer = FUNCTIONS[name].safeParse(reply.data);
      if (!answer.success) throw new StepError("unexpected_answer", false);
      return answer.data as never;
    },

    async downloadInvoice({ orgId, invoiceId }) {
      if (!id.safeParse(orgId).success || !id.safeParse(invoiceId).success) throw new StepError("not_allowed", false);
      try {
        const { data, error } = await supabase.storage.from(BUCKET).download(`${orgId}/${invoiceId}`);
        if (!error) return new Uint8Array(await data.arrayBuffer());
        const status = Number((error as { status?: unknown }).status);
        if (status === 400 || status === 404) return null; // how the Storage API says "no such file"
      } catch {
        // Reported below, like every other failure to reach it.
      }
      throw new StepError("unavailable", true);
    },
  };
}
