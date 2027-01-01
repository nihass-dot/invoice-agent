// What the tests of the whole path share: a queued run, the people who answer it, and what the database then says.
import { createHash, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { Client, Connection } from "@temporalio/client";
import { expect } from "vitest";
import { ask, key, pdf, requireLocalStack, sql, startAgent, startBridge, startTemporal, stopAll, until, url } from "./local.ts";

/** The test's own way to the engine. Set by `startAll`. */
export const engine = {} as { client: Client };
export const uploader = randomUUID();
export const approver = randomUUID();
const orgs: string[] = [];
const files: string[] = [];
const closers: (() => Promise<unknown>)[] = [];

// The bridge runs with a time scale of 0.001: an hour is 3.6 seconds, and the 168 hours here are ten minutes.
export const automatic = { enabled: true, max: 123456, confidence: 0.9, currency: "EUR", hours: 168 };

export function addOrg(settings: Partial<typeof automatic> = {}): string {
  const s = { ...automatic, ...settings };
  const org = randomUUID();
  orgs.push(org);
  sql(`insert into public.organizations (id, name, slug, created_by) values ('${org}', 'Flow', 'flow-${org.slice(0, 8)}', '${uploader}');
    insert into public.memberships (org_id, user_id, role) values ('${org}', '${uploader}', 'owner'), ('${org}', '${approver}', 'approver') on conflict do nothing;
    insert into public.approval_settings (org_id, auto_approve_enabled, auto_approve_max_minor, auto_approve_daily_max_minor, min_confidence, currency, sla_hours)
      values ('${org}', ${s.enabled}, ${s.max}, 1000000000, ${s.confidence}, '${s.currency}', ${s.hours});`);
  return org;
}

export type Run = { run: string; org: string; invoice: string; workflow: string };

/** Uploads a file and queues its run. `before` runs in between, with the invoice's id, and `after` in the same transaction as the queueing. */
export async function queue(org: string, marker = "", before?: (invoice: string) => string, after?: (invoice: string) => string): Promise<Run> {
  const invoice = randomUUID();
  const bytes = pdf(marker, invoice);
  const { error } = await createClient(url, key, { auth: { persistSession: false } }).storage.from("invoices").upload(`${org}/${invoice}`, bytes, { contentType: "application/pdf" });
  expect(error).toBeNull();
  files.push(`${org}/${invoice}`);
  await ask(`insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
    values ('${invoice}', '${org}', '${uploader}', 'Sentinel-File.pdf', 'application/pdf', ${bytes.byteLength}, '${createHash("sha256").update(bytes).digest("hex")}', 'uploaded', now());
    ${before?.(invoice) ?? ""}`);
  const run = await ask(`begin; select public.enqueue_approval_run('${invoice}'); ${after?.(invoice) ?? ""} commit;`);
  return { run, org, invoice, workflow: await ask(`select workflow_id from public.approval_runs where id = '${run}'`) };
}

export const status = (r: Run) => ask(`select status || coalesce('/' || outcome, '') from public.approval_runs where id = '${r.run}'`);
export const reasons = (r: Run) => ask(`select array_to_string(rules_reasons, ' ') from public.approval_runs where id = '${r.run}'`);
export const ledger = (r: Run) => ask(`select coalesce(string_agg(kind || ' ' || amount_minor || ' ' || currency, ', ' order by created_at, kind), 'nothing') from public.ledger_entries where run_id = '${r.run}'`);
export const events = (r: Run) => ask(`select string_agg(event, ' ' order by id) from public.audit_log where run_id = '${r.run}'`);
export const waiting = (r: Run) => until("a person to be asked", async () => (await status(r)) === "awaiting_human");
export const finished = async (r: Run) => {
  await until("the run to end", async () => (await status(r)).includes("/"));
  return { result: await engine.client.workflow.getHandle(r.workflow).result(), status: await status(r) };
};

/** As a signed-in person, through the function the app will use. */
export const signedIn = (statement: string) =>
  ask(`begin; set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${approver}","role":"authenticated"}', true); ${statement}; commit;`);
/** `seen`: the reading on the person's screen, when it is not the newest. */
export const decide = (r: Run, decision: "approved" | "rejected", seen?: string) =>
  signedIn(`select public.decide_approval(t.id, '${decision}', 'Sentinel-Reason', ${seen ? `'${seen}'` : "t.extraction_id"}) from public.approval_tasks t where t.run_id = '${r.run}'`);

/** As if the relay had stopped after delivering and before saying so. Only while the run goes on: afterwards the database closes the work itself. */
export async function deliverAgain(r: Run) {
  sql(`update public.workflow_outbox set delivered_at = null, last_error_code = null, available_at = now() where run_id = '${r.run}'`);
  const left = () => ask(`select count(*) from public.workflow_outbox where run_id = '${r.run}' and delivered_at is null`);
  await until("the second delivery", async () => (await left()) === "0");
  expect(await ask(`select count(*) from public.workflow_outbox where run_id = '${r.run}' and last_error_code is not null`)).toBe("0");
}

/** How often a workflow with this run's id was ever started. */
export const starts = async (r: Run) => {
  let count = 0;
  for await (const _ of engine.client.workflow.list({ query: `WorkflowId = '${r.workflow}'` })) count += _ ? 1 : 0;
  return count;
};

/** The database's people, an engine, the agent service and the settings for a bridge. */
export async function startAll(temporalData?: string) {
  requireLocalStack();
  sql(`insert into auth.users (id, email) values ('${uploader}', '${uploader}@example.com'), ('${approver}', '${approver}@example.com')`);
  const connected = async (address: string) => {
    const connection = await Connection.connect({ address, connectTimeout: 1000 });
    await connection.workflowService.describeNamespace({ namespace: "default" });
    engine.client = new Client({ connection, identity: "test" });
    closers.push(() => connection.close());
    return true;
  };
  const [temporal, agent] = await Promise.all([startTemporal(connected, { data: temporalData }), startAgent()]);
  const settings = {
    SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key, AGENT_SERVICE_URL: agent.url, AGENT_SERVICE_TOKEN: agent.token,
    TEMPORAL_ADDRESS: temporal.address, BRIDGE_POLL_MS: "200", WORKFLOW_TIME_SCALE: "0.001",
  };
  return { temporal, agent, settings, connected };
}

/** Nothing here may keep the rest from being cleaned up. */
export async function endAll(bridge?: Awaited<ReturnType<typeof startBridge>>) {
  await bridge?.stop(); // first, so that it takes no more work
  await Promise.allSettled(closers.map((close) => close()));
  await stopAll();
  const removed = files.length > 0 ? await createClient(url, key, { auth: { persistSession: false } }).storage.from("invoices").remove(files) : { error: null };
  sql(`${orgs.map((org) => `delete from public.organizations where id = '${org}';`).join("")} delete from auth.users where id in ('${uploader}', '${approver}');`);
  expect(removed.error).toBeNull();
}
