// The whole path: a queued run, the relay, a real Temporal server, the real database functions, the real agent service
// with its fake provider (which always reads EUR 1,234.56 unless a marker in the file says otherwise).
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { fileURLToPath } from "node:url";
import type { Client } from "@temporalio/client";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createEngine } from "../src/temporal.ts";
import { addOrg, approver, type automatic, decide, deliverAgain, endAll, engine, events, finished, ledger, queue, reasons, type Run, signedIn, startAll, starts, status, uploader, waiting } from "./flow.ts";
import { ask, key, sql, startBridge, until } from "./local.ts";

let bridge: Awaited<ReturnType<typeof startBridge>>;
let client: Client;
let agentToken = "";

const historyText = async (workflow: string) => {
  const { events: list } = await client.workflow.getHandle(workflow).fetchHistory();
  // Payloads come as base64: decoded here, so that a search finds what is really in them.
  // The history's own size is left out: it could be equal to an amount by chance.
  return JSON.stringify(list, (name, value: unknown) => (name === "historySizeBytes" ? undefined : name === "data" && typeof value === "string" ? Buffer.from(value, "base64").toString() : value));
};

beforeAll(async () => {
  const all = await startAll();
  client = engine.client;
  agentToken = all.agent.token;
  // One test stops a workflow to start it under another id, so the reconciler must not be quicker.
  bridge = await startBridge({ ...all.settings, BRIDGE_RECONCILE_MS: "3600000" });
});

afterAll(async () => {
  await endAll(bridge);
  // Windows has no polite way to stop another process.
  if (bridge && process.platform !== "win32") expect(bridge.said.at(-1)).toBe("bridge: stopped");
});

describe("automatic approval", () => {
  it("happens when every rule holds, and never starts a second time", async () => {
    const r = await queue(addOrg());
    expect(await finished(r)).toEqual({ result: "approved_auto", status: "completed/approved_auto" });
    expect(await createEngine(client).start(r.workflow, { runId: r.run, orgId: r.org, invoiceId: r.invoice })).toBe("already_started");
    expect(await starts(r)).toBe(1);
    expect(await ledger(r)).toBe("hold 123456 EUR, post 123456 EUR");
    expect(await events(r)).toBe("run_queued run_started extraction_started extraction_finished rules_decided ledger_hold ledger_post run_finished");
  });

  const memberReadings = (invoice: string) => `insert into public.invoice_extractions
    (org_id, invoice_id, requested_by, status, started_at, finished_at, vendor_name, currency, total_minor, confidence, overall_confidence, problems, model, prompt_version, provider)
    select org_id, id, uploaded_by, 'succeeded', now() - interval '1 minute' * n, now(), 'Sentinel-Vendor', 'EUR', 4711, '{"total_minor":1,"currency":1}', 1, '{}', 'm', 'v', 'p'
      from public.invoices, generate_series(1, 3) n where id = '${invoice}';`;
  const memberReading = (invoice: string) => `insert into public.invoice_extractions (org_id, invoice_id, requested_by)
    select org_id, id, uploaded_by from public.invoices where id = '${invoice}';`;

  it.concurrent.each<[string, Partial<typeof automatic>, string, string, ((invoice: string) => string)?]>([
    ["auto_disabled", { enabled: false }, "", "hold 123456 EUR"],
    ["above_limit", { max: 123455 }, "", "hold 123456 EUR"],
    ["other_currency", { currency: "USD" }, "", "hold 123456 EUR"],
    ["low_confidence", { confidence: 0.91 }, "", "hold 123456 EUR"],
    ["needs_review negative_total", {}, "fake:negative", "nothing"],
    ["zero_total", {}, "fake:zero", "hold 0 EUR"],
    ["missing_vendor", {}, "fake:no_vendor", "hold 123456 EUR"],
    ["missing_total", {}, "fake:no_total", "nothing"],
    ["missing_currency", {}, "fake:no_currency", "nothing"],
    ["extraction_failed", {}, "fake:unavailable", "nothing"],
    ["member_recorded", {}, "", "hold 4711 EUR", memberReadings],
    ["extraction_failed", {}, "", "nothing", memberReading],
  ])("does not happen, and a person is asked: %s (%j %s)", async (why, settings, marker, books, before) => {
    const r = await queue(addOrg(settings), marker, before);
    await waiting(r);
    expect(await reasons(r)).toBe(why);
    expect(await ledger(r)).toBe(books);
    expect(sql(`select status from public.invoices where id = '${r.invoice}'`)).toBe("awaiting_approval");
    if (marker === "fake:unavailable") expect(sql(`select string_agg(attempt || ' ' || error_code, ', ' order by attempt) from public.invoice_extractions where invoice_id = '${r.invoice}'`)).toBe("first:1 provider_unavailable, first:2 provider_unavailable, first:3 provider_unavailable");
    if (before) expect(sql(`select detail ->> 'code' from public.audit_log where run_id = '${r.run}' and event = 'extraction_failed'`)).toBe(before === memberReading ? "run_in_progress" : "invoice_run_limit");
  });

  it("does not happen for a run that was opened again", async () => {
    const org = addOrg();
    const first = await queue(org);
    await finished(first);
    const run = sql(`update public.invoices set status = 'needs_attention' where id = '${first.invoice}'; select public.enqueue_approval_run('${first.invoice}', true)`);
    const again = { ...first, run, workflow: sql(`select workflow_id from public.approval_runs where id = '${run}'`) };
    await waiting(again);
    expect(await reasons(again)).toBe("reopened");
  });
});

describe("a person's answer", () => {
  it("rejected: gives the hold back and ends the run, however often it is told", async () => {
    const r = await queue(addOrg({ enabled: false }));
    await waiting(r);
    await deliverAgain(r); // the start
    expect(await starts(r)).toBe(1);
    // The decision three times: from the relay, and twice more straight after it.
    await decide(r, "rejected");
    const decision = await ask(`select d.id from public.approval_decisions d join public.approval_tasks t on t.id = d.task_id where t.run_id = '${r.run}'`);
    const again = () => createEngine(client).signal(r.workflow, { name: "decision", decisionId: decision });
    expect(["delivered", "no_workflow"]).toContain(await again());
    expect(["delivered", "no_workflow"]).toContain(await again()); // it may already have ended
    expect(await finished(r)).toEqual({ result: "rejected", status: "completed/rejected" });
    expect(await ledger(r)).toBe("hold 123456 EUR, release 123456 EUR");
    expect(await events(r)).toBe("run_queued run_started extraction_started extraction_finished rules_decided ledger_hold task_created decision_made ledger_release run_finished");
  });

  it("approved: posts the amount", async () => {
    const r = await queue(addOrg({ enabled: false }));
    await waiting(r);
    await decide(r, "approved");
    expect(await finished(r)).toEqual({ result: "approved", status: "completed/approved" });
    expect(await ledger(r)).toBe("hold 123456 EUR, post 123456 EUR");
  });

  it("is carried out by a workflow that had to be started again, without reading the invoice again", async () => {
    // A file that is not what the database says: the one reading fails for good.
    const r = await queue(addOrg(), "", (invoice) => `update public.invoices set size_bytes = size_bytes + 1 where id = '${invoice}';`);
    await waiting(r);
    // The engine loses the workflow, and the person answers meanwhile.
    await client.workflow.getHandle(r.workflow).terminate();
    await decide(r, "rejected");
    // Another workflow id stands for "forgotten": the engine deletes at a time of its own choosing.
    const again = { ...r, workflow: `${r.workflow}-again` };
    expect(await createEngine(client).start(again.workflow, { runId: r.run, orgId: r.org, invoiceId: r.invoice })).toBe("started");
    expect(await finished(again)).toEqual({ result: "rejected", status: "completed/rejected" });
    expect(await ask(`select count(*) from public.invoice_extractions where invoice_id = '${r.invoice}'`)).toBe("1");
  });

  it("does not come from a signal: only the database's own record counts", async () => {
    const r = await queue(addOrg({ enabled: false }));
    await waiting(r);
    const handle = client.workflow.getHandle(r.workflow);
    await handle.signal("decision", { decisionId: randomUUID(), decision: "approved" });
    await handle.signal("decision", { decisionId: randomUUID(), decision: "approved" });
    // It looks once by itself, and at least once more because of the signals.
    await until("the workflow to look", async () => (await historyText(r.workflow)).split("awaiting_human").length > 2);
    expect([await status(r), await ledger(r)]).toEqual(["awaiting_human", "hold 123456 EUR"]);
    await decide(r, "rejected");
    expect((await finished(r)).result).toBe("rejected");
  });
});

describe("the clock", () => {
  const task = (r: Run, what: string) => ask(`select ${what} from public.approval_tasks where run_id = '${r.run}'`);
  const escalated = (r: Run) => until("the escalation", async () => (await task(r, "escalated_at is not null")) === "t");
  const late = "extract(epoch from escalated_at - due_at) between 0 and 5";

  it.concurrent("nobody answers: due soon, overdue, expired, and never approved", async () => {
    const r = await queue(addOrg({ enabled: false, hours: 1 }));
    expect(await finished(r)).toEqual({ result: "expired", status: "needs_attention/expired" });
    expect(await events(r)).toBe("run_queued run_started extraction_started extraction_finished rules_decided ledger_hold task_created due_soon overdue expired ledger_release run_finished");
    expect(await ledger(r)).toBe("hold 123456 EUR, release 123456 EUR");
    expect(await ask(`select status from public.invoices where id = '${r.invoice}'`)).toBe("needs_attention");
    expect(await task(r, `due_at - created_at = interval '3 seconds' and expires_at - due_at = interval '6 seconds' and ${late}`)).toBe("t");
  });

  it.concurrent("an answer after the deadline still counts", async () => {
    const r = await queue(addOrg({ enabled: false, hours: 6 }));
    await escalated(r);
    await decide(r, "approved");
    expect(await finished(r)).toEqual({ result: "approved", status: "completed/approved" });
    expect((await events(r)).match(/overdue/g)).toHaveLength(1);
    expect(await ledger(r)).toBe("hold 123456 EUR, post 123456 EUR");
  });

  it.concurrent("another reading does not move it, and an answer to the older reading is refused", async () => {
    const r = await queue(addOrg({ enabled: false, hours: 6 }));
    await waiting(r);
    const [seen, times] = [await task(r, "extraction_id"), await task(r, "created_at || ' ' || due_at || ' ' || expires_at")];
    await signedIn(`select public.request_reextraction('${r.invoice}')`);
    await until("the new reading", async () => (await task(r, "extraction_id")) !== seen);
    await expect(decide(r, "approved", seen)).rejects.toThrow("stale_extraction");
    expect(await status(r)).toBe("awaiting_human");
    await escalated(r);
    expect(await task(r, late)).toBe("t");
    expect(await task(r, "created_at || ' ' || due_at || ' ' || expires_at")).toBe(times);
    await decide(r, "approved");
    expect((await finished(r)).result).toBe("approved");
    expect(await ask(`select count(*) from public.invoice_extractions where invoice_id = '${r.invoice}'`)).toBe("2");
  });
});

it("every workflow of this file can be replayed: the same history leads the code to the same steps", async () => {
  // Proves that the code decides nothing by chance or by the clock. These histories are from this version of the code: it
  // does not prove that a changed workflow can go on with approvals that an earlier version started.
  const failed: string[] = [];
  let replayed = 0;
  const workflowsPath = fileURLToPath(new URL("../src/workflows/approve-invoice.ts", import.meta.url));
  for await (const { workflowId, error } of Worker.runReplayHistories({ workflowsPath }, client.workflow.list().intoHistories())) {
    replayed++;
    if (error) failed.push(`${workflowId}: ${error.message}`);
  }
  expect(failed).toEqual([]);
  expect(replayed).toBeGreaterThan(10);
}, 90_000);

it("the engine's history holds ids and fixed words: nothing from an invoice, no key and no secret", async () => {
  const all: string[] = [];
  for await (const { workflowId } of client.workflow.list()) all.push(await historyText(workflowId));
  const text = all.join("\n");
  expect(all.length).toBeGreaterThan(10);
  expect(text).toContain("approved_auto"); // the payloads are readable here, so the next lines mean something
  for (const secret of ["Sentinel", "Fake Vendor", uploader, approver, "FAKE-", "_minor", "example.com", "storage_path", "sha256", agentToken, key, hostname()]) expect(text).not.toContain(secret);
  expect(text).not.toMatch(/[:"[,]-?(123456|19706|4711|500)[",\]}]/); // the amounts, as a value of their own
  expect(bridge.said).toEqual(["bridge: starting", "bridge: running"]);
});
