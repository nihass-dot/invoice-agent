import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Runs SQL inside the LOCAL Supabase database container, as a developer would with `psql`. Never a hosted project. */
async function psql(sql: string): Promise<string> {
  const args = ["exec", "supabase_db_invoice", "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-qtA", "-c", sql];
  return (await run("docker", args)).stdout.trim();
}

/** A value as an SQL literal. */
const literal = (value: string | number | null) =>
  value === null ? "null" : typeof value === "number" ? String(value) : `'${value.replaceAll("'", "''")}'`;

/**
 * Makes a run look `minutes` old, by running SQL inside the LOCAL Supabase database container (project id `invoice`).
 * Rows in `invoice_extractions` cannot be written by any app role, and waiting five real minutes for a stale-run test
 * is not practical, so the test harness reaches the local database the way a developer would with `psql`.
 * Never points at a hosted project: it only talks to the Docker container of the local stack.
 */
export async function ageRun(runId: string, minutes: number): Promise<void> {
  if (!UUID.test(runId) || !Number.isInteger(minutes)) throw new Error("ageRun: bad arguments");
  await psql(`update public.invoice_extractions set started_at = now() - interval '${minutes} minutes' where id = '${runId}'`);
}

/** What the workflow's reading of an invoice says. */
export type WorkflowReading = { vendor?: string | null; total?: number | null; currency?: string | null };

const readSql = (invoiceId: string, { vendor = "Acme Ltd", total = 20_000, currency = "USD" }: WorkflowReading) => {
  const known = Object.entries({ vendor_name: vendor, total_minor: total, currency }).filter(([, value]) => value !== null);
  const confidence = JSON.stringify(Object.fromEntries(known.map(([name]) => [name, 0.97])));
  return `
    select extraction_id into x from public.wf_start_extraction(r, '${invoiceId}', 'test:' || gen_random_uuid());
    perform public.wf_record_extraction(r, '${invoiceId}', x, ${literal(vendor)}, null, null, null, ${literal(currency)},
      ${literal(total)}, null, ${literal(confidence)}::jsonb, 0.97, '{}', 'fake-model', 'v1', 'fake', 1, 1, 1, false);`;
};

/**
 * Takes an uploaded invoice to the point where it waits for a person, through the worker's own functions and without
 * Temporal (the workflow itself is tested in `services/bridge`). Returns the task's id.
 */
export async function waitForPerson(invoiceId: string, reading: WorkflowReading | "unreadable" = {}): Promise<string> {
  if (!UUID.test(invoiceId)) throw new Error("waitForPerson: bad arguments");
  await psql(`do $test$ declare r uuid; x uuid; begin
    r := public.enqueue_approval_run('${invoiceId}');
    perform public.wf_start_run(r, '${invoiceId}');
    ${reading === "unreadable" ? "" : readSql(invoiceId, reading)}
    perform public.wf_evaluate_rules(r, '${invoiceId}');
    perform public.wf_ledger(r, '${invoiceId}', 'hold');
    perform public.wf_create_task(r, '${invoiceId}');
  end $test$`);
  return psql(`select id from public.approval_tasks where invoice_id = '${invoiceId}'`);
}

/** The workflow reads a waiting invoice again. */
export async function readAgain(invoiceId: string, reading: WorkflowReading): Promise<void> {
  if (!UUID.test(invoiceId)) throw new Error("readAgain: bad arguments");
  await psql(`do $test$ declare r uuid; x uuid; begin
    select id into strict r from public.approval_runs where invoice_id = '${invoiceId}' and finished_at is null;
    ${readSql(invoiceId, reading)}
  end $test$`);
}

/** Moves a task's whole clock back, so it is due soon or overdue without waiting. */
export async function ageTask(taskId: string, hours: number): Promise<void> {
  if (!UUID.test(taskId) || !Number.isInteger(hours)) throw new Error("ageTask: bad arguments");
  await psql(`update public.approval_tasks set created_at = created_at - interval '${hours} hours', due_at = due_at - interval '${hours} hours', expires_at = expires_at - interval '${hours} hours' where id = '${taskId}'`);
}

/** Queues an approval run that no worker has picked up, as when the workflow engine is down. */
export async function queueRun(invoiceId: string): Promise<void> {
  if (!UUID.test(invoiceId)) throw new Error("queueRun: bad arguments");
  await psql(`select public.enqueue_approval_run('${invoiceId}')`);
}

/** What the workflow does last: it carries out a person's decision, or ends a run that broke down. */
export async function finishRun(invoiceId: string, ending: "approved" | "rejected" | "failed"): Promise<void> {
  if (!UUID.test(invoiceId)) throw new Error("finishRun: bad arguments");
  const books = { approved: "post", rejected: "release", failed: null }[ending];
  await psql(`do $test$ declare r uuid; begin
    select id into strict r from public.approval_runs where invoice_id = '${invoiceId}' and finished_at is null;
    ${books ? `perform public.wf_ledger(r, '${invoiceId}', '${books}');` : ""}
    perform public.wf_finalize(r, '${invoiceId}', '${ending}', ${ending === "failed" ? "'internal_error'" : "null"});
  end $test$`);
}
