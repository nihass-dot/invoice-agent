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
    select id into strict r from public.approval_runs where invoice_id = '${invoiceId}' and finished_at is null;
    perform public.wf_start_run(r, '${invoiceId}');
    ${reading === "unreadable" ? "" : readSql(invoiceId, reading)}
    perform public.wf_evaluate_rules(r, '${invoiceId}');
    perform public.wf_ledger(r, '${invoiceId}', 'hold');
    perform public.wf_create_task(r, '${invoiceId}');
  end $test$`);
  return psql(`select id from public.approval_tasks where invoice_id = '${invoiceId}'`);
}

/** Takes an uploaded invoice to the point where it has been read and the rules have yet to judge it. */
export async function readyToJudge(invoiceId: string, reading: WorkflowReading): Promise<void> {
  if (!UUID.test(invoiceId)) throw new Error("readyToJudge: bad arguments");
  await psql(`do $test$ declare r uuid; x uuid; begin
    select id into strict r from public.approval_runs where invoice_id = '${invoiceId}' and finished_at is null;
    perform public.wf_start_run(r, '${invoiceId}');
    ${readSql(invoiceId, reading)}
  end $test$`);
}

/** What the rules say, in a transaction that stays open for a moment, so that two started together overlap. */
export async function judgeSlowly(invoiceId: string): Promise<string> {
  if (!UUID.test(invoiceId)) throw new Error("judgeSlowly: bad arguments");
  return psql(`begin;
    select e.decision || ':' || array_to_string(e.reasons, ',')
      from public.approval_runs r, public.wf_evaluate_rules(r.id, r.invoice_id) e where r.invoice_id = '${invoiceId}' and r.finished_at is null;
    do $test$ begin perform pg_sleep(0.5); end $test$;
    commit;`);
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

/**
 * Makes an invoice look uploaded before uploads started an approval (spec 004 T10): no run, status `uploaded`. Only such
 * an invoice can be deleted. The log refuses deletes, so its guard is off inside this one transaction.
 */
export async function withoutApproval(invoiceId: string): Promise<void> {
  if (!UUID.test(invoiceId)) throw new Error("withoutApproval: bad arguments");
  await psql(`begin;
    alter table public.audit_log disable trigger audit_log_append_only;
    delete from public.approval_runs where invoice_id = '${invoiceId}';
    alter table public.audit_log enable trigger audit_log_append_only;
    update public.invoices set status = 'uploaded' where id = '${invoiceId}';
    commit;`);
}

/** When an invoice's approval is due and when it expires, as the database says. */
export async function taskDeadlines(invoiceId: string): Promise<string> {
  if (!UUID.test(invoiceId)) throw new Error("taskDeadlines: bad arguments");
  return psql(`select due_at, expires_at from public.approval_tasks where invoice_id = '${invoiceId}'`);
}

/** Keeps the bridge away from work that other tests left behind, until `releaseQueue`. */
export const holdQueue = () => psql("update public.workflow_outbox set available_at = 'infinity' where delivered_at is null");
export const releaseQueue = () => psql("update public.workflow_outbox set available_at = now() where available_at = 'infinity' and delivered_at is null");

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
