import type { Answer, Db, FunctionName } from "../src/db.ts";
import type { Engine, Signal } from "../src/engine.ts";
import { StepError } from "../src/errors.ts";

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const ORG = uuid(1);
export const RUN = uuid(2);
export const INVOICE = uuid(3);
export const READING = uuid(4);
export const REF = { runId: RUN, invoiceId: INVOICE };

export const goodAnswer = () => ({
  fields: { vendor_name: "Acme", invoice_number: "A-1", invoice_date: "2026-12-01", due_date: null, currency: "USD", total_minor: 5000, tax_minor: null },
  confidence: { vendor_name: 0.99, invoice_number: 0.99, invoice_date: 0.99, currency: 0.99, total_minor: 0.99 },
  overall_confidence: 0.98,
  problems: [] as string[],
  provenance: { model: "fake", prompt_version: "v1", provider: "fake", input_tokens: 1, output_tokens: 1, duration_ms: 1, used_vision: false },
});

type Call = { name: string; args: Record<string, unknown> };

/** A Db whose functions are the given ones. Anything else it is asked for fails the test. */
export function fakeDb(functions: Partial<Record<FunctionName, (args: Record<string, unknown>) => unknown>>, file: Uint8Array | null = new Uint8Array(10)) {
  const calls: Call[] = [];
  const downloads: unknown[] = [];
  const db: Db = {
    async call<N extends FunctionName>(name: N, args: object) {
      calls.push({ name, args: args as Record<string, unknown> });
      const run = functions[name];
      if (!run) throw new Error(`the test did not expect ${name}`);
      return run(args as Record<string, unknown>) as Answer<N>;
    },
    async downloadInvoice(which) {
      downloads.push(which);
      return file;
    },
  };
  return { db, calls, downloads, names: () => calls.map((call) => call.name) };
}

export type Row = Answer<"wf_claim_outbox">[number];
export const work = (n: number, more: Partial<Row> = {}): Row => ({
  outbox_id: uuid(100 + n), kind: "start_run", org_id: ORG, run_id: uuid(200 + n), invoice_id: uuid(300 + n),
  workflow_id: `approve-invoice:${n}`, decision_id: null, attempts: 1, ...more,
});

/** An outbox that lends work out for a minute of `clock.now`, like the real one. */
export function fakeOutbox(rows: Row[]) {
  const clock = { now: 0 };
  const state = rows.map((row) => ({ row, free: 0, done: false, error: null as string | null }));
  let markFails = 0;
  const { db, calls } = fakeDb({
    wf_claim_outbox: ({ batch }) =>
      state.filter((s) => !s.done && s.free <= clock.now).slice(0, batch as number).map((s) => {
        s.free = clock.now + 60;
        return s.row;
      }),
    wf_mark_delivered: ({ outbox, error }) => {
      if (markFails > 0) {
        markFails--;
        throw new StepError("unavailable", true);
      }
      const s = state.find((entry) => entry.row.outbox_id === outbox)!;
      if (error) s.error = error as string;
      else s.done = true;
      return undefined;
    },
  });
  return { db, calls, state, clock, failNextMark: () => void markFails++ };
}

/** Starts and signals like Temporal: one workflow per id, and every signal it was sent. */
export function fakeEngine() {
  const workflows = new Map<string, { input: unknown; signals: Signal[] }>();
  const ended = new Set<string>();
  const engine: Engine = {
    async ping() {},
    async start(id, input) {
      if (workflows.has(id)) return "already_started";
      workflows.set(id, { input, signals: [] });
      return "started";
    },
    async signal(id, signal) {
      const workflow = workflows.get(id);
      if (!workflow) return "no_workflow";
      workflow.signals.push(signal);
      return "delivered";
    },
    async look(id) {
      return ended.has(id) ? "ended" : workflows.has(id) ? "running" : "missing";
    },
  };
  return { engine, workflows, ended };
}
