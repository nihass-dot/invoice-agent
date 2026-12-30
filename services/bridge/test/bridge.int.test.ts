// The relay and the steps against the real database functions and storage. Setting up needs rights that no key has
// (queueing a run is internal until task T10), so it goes through psql in the local database's container.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createActivities } from "../src/activities.ts";
import type { AgentClient } from "../src/agent.ts";
import { createDb } from "../src/db.ts";
import { relayOnce } from "../src/relay.ts";
import { fakeEngine, goodAnswer } from "./helpers.ts";

const url = process.env.SUPABASE_URL ?? "";
const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
const container = process.env.SUPABASE_DB_CONTAINER ?? "supabase_db_invoice";

const sql = (text: string) => execFileSync("docker", ["exec", "-i", container, "psql", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres"], { input: text, encoding: "utf8" }).trim();

const file = new TextEncoder().encode(`%PDF-1.4 ${randomUUID()}`);
const user = randomUUID();
const org = randomUUID();
const invoice = randomUUID();
const other = randomUUID();
const db = createDb({ url, serviceRoleKey: key });
const { engine, workflows } = fakeEngine();
const extract = vi.fn<AgentClient["extract"]>(async () => ({ ok: true, body: goodAnswer() }));
const steps = createActivities({ db, agent: { extract } });
let ref = { runId: "", invoiceId: invoice };

const twice = async (step: () => Promise<unknown>) => {
  await step();
  await step();
};
const addInvoice = (id: string, sha: string) => `insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
  values ('${id}', '${org}', '${user}', 'file.pdf', 'application/pdf', ${file.byteLength}, '${sha}', 'uploaded', now());`;
const events = (run: string) => sql(`select string_agg(event, ' ' order by id) from public.audit_log where run_id = '${run}'`);

beforeAll(async () => {
  if (!url || !key) throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (see README.md) to run these tests.");
  if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(`${url}/`)) throw new Error("These tests only run against the local stack.");
  sql(`insert into auth.users (id, email) values ('${user}', '${user}@example.com');
    insert into public.organizations (id, name, slug, created_by) values ('${org}', 'Bridge', 'bridge-${org.slice(0, 8)}', '${user}');
    insert into public.approval_settings (org_id, auto_approve_enabled, auto_approve_max_minor) values ('${org}', true, 10000);
    ${addInvoice(invoice, createHash("sha256").update(file).digest("hex"))} ${addInvoice(other, createHash("sha256").update(other).digest("hex"))}`);
  const { error } = await createClient(url, key, { auth: { persistSession: false } }).storage.from("invoices").upload(`${org}/${invoice}`, file, { contentType: "application/pdf" });
  expect(error).toBeNull();
  ref = { runId: sql(`select public.enqueue_approval_run('${invoice}')`), invoiceId: invoice };
});

afterAll(async () => {
  if (!url || !key) return;
  await createClient(url, key, { auth: { persistSession: false } }).storage.from("invoices").remove([`${org}/${invoice}`]);
  sql(`delete from public.organizations where id = '${org}'; delete from auth.users where id = '${user}';`);
});

describe("the bridge and the real database", () => {
  it("carries a queued run to the engine once, also when it is told twice", async () => {
    const waiting = `select count(*) from public.workflow_outbox where run_id = '${ref.runId}' and delivered_at is null`;
    await relayOnce({ db, engine, batch: 50 });
    expect(workflows.get(`approve-invoice:${invoice}:1`)?.input).toEqual({ runId: ref.runId, orgId: org, invoiceId: invoice });
    expect(sql(waiting)).toBe("0");
    // As if the relay had stopped between the delivery and the mark.
    sql(`update public.workflow_outbox set delivered_at = null, available_at = now() where run_id = '${ref.runId}'`);
    const before = workflows.size;
    await relayOnce({ db, engine, batch: 50 });
    expect([workflows.size, sql(waiting)]).toEqual([before, "0"]);
  });

  it("takes an invoice to an automatic approval, with every step done twice and counted once", async () => {
    await twice(async () => expect(await steps.startRun(ref)).toEqual({ status: "running", slaSeconds: 48 * 3600 }));
    await twice(async () => expect(await steps.readInvoice(ref, "first:1")).toEqual({ outcome: "succeeded" }));
    expect(extract).toHaveBeenCalledTimes(1);
    expect(extract.mock.calls[0]![0].bytes).toEqual(file);
    await twice(async () => expect(await steps.evaluateRules(ref)).toEqual({ decision: "auto_approve", reasons: [] }));
    expect(await steps.hold(ref)).toBe(await steps.hold(ref));
    expect(await steps.post(ref)).toBe(await steps.post(ref));
    await twice(async () => expect(await steps.finish(ref, "approved")).toBe("approved_auto"));
    expect(await steps.runState(ref)).toMatchObject({ run_status: "completed", outcome: "approved_auto", task_id: null });
    expect(events(ref.runId)).toBe("run_queued run_started extraction_started extraction_finished rules_decided ledger_hold ledger_post run_finished");
  });

  it("takes one that cannot be read to a person, and ends a broken run with nothing in the books", async () => {
    const run = { runId: sql(`select public.enqueue_approval_run('${other}')`), invoiceId: other };
    await steps.startRun(run);
    expect(await steps.readInvoice(run, "first:1")).toMatchObject({ outcome: "failed", code: "internal_error" }); // no file in storage
    expect(await steps.evaluateRules(run)).toEqual({ decision: "needs_human", reasons: ["extraction_failed"] });
    expect(await steps.hold(run)).toBeNull();
    const task = await steps.createTask(run, 60);
    expect(await steps.createTask(run)).toEqual(task);
    await expect(steps.escalate(run)).rejects.toMatchObject({ code: "not_due", retryable: true });
    await expect(steps.expire(run)).rejects.toMatchObject({ code: "not_due", retryable: true });
    await expect(steps.noteDueSoon(run)).rejects.toMatchObject({ code: "not_due", retryable: true });
    await twice(async () => await steps.noteBusy(run));
    await twice(async () => expect(await steps.fail(run, "internal_error")).toBe("failed"));
    expect(await steps.runState(run)).toMatchObject({ run_status: "needs_attention", task_status: "expired" });
    expect(events(run.runId)).toBe("run_queued run_started extraction_started extraction_failed rules_decided task_created extraction_failed run_failed");
  });

  it("is refused by the database when a run and an invoice do not belong together", async () => {
    const mixed = { runId: ref.runId, invoiceId: other };
    await expect(steps.startRun(mixed)).rejects.toMatchObject({ code: "not_found", retryable: false });
    await expect(steps.fail(mixed, "internal_error")).rejects.toMatchObject({ code: "not_found" });
  });

  it("tells a wrong key from a missing file and from an outage", async () => {
    const wrong = createDb({ url, serviceRoleKey: "wrong" });
    await expect(wrong.call("wf_run_state", { run: ref.runId, invoice })).rejects.toMatchObject({ code: "misconfigured", retryable: false });
    expect(await db.downloadInvoice({ orgId: org, invoiceId: other })).toBeNull();
    const nobody = createDb({ url: "http://127.0.0.1:9", serviceRoleKey: key });
    await expect(nobody.call("wf_run_state", { run: ref.runId, invoice })).rejects.toMatchObject({ code: "unavailable", retryable: true });
  });
});
