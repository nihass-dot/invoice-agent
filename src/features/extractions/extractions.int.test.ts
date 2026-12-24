import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createInvoiceRepo } from "@/features/invoices/repo";
import { uploadInvoice } from "@/features/invoices/service";
import { createMemberRepo } from "@/features/members/repo";
import { startAgent, type RunningAgent } from "@/test/agent";
import { ageRun } from "@/test/database";
import { addMember, createOrgFixture, type OrgFixture } from "@/test/fixtures";
import { createTestUser, type TestUser } from "@/test/integration";
import { fakePdf, uniquePdf } from "@/test/samples";
import { createAgentClient } from "./agent-client";
import { createExtractionQueryRepo, createExtractionRepo } from "./repo";
import { listExtractions, runExtraction, type AgentCall, type AgentClient, type ExtractionRun } from "./service";

// Spec 003 T4: the web side against the real local Supabase (database functions, row security, Storage) and the REAL
// agent service running with the fake provider. Run `npm run db:start` first; the agent needs the Python packages in
// `services/agents` (a virtualenv there, or `AGENT_PYTHON`).

let agent: RunningAgent;
let f: OrgFixture;
let real: AgentClient;
/** A client for an agent that is not there: connection refused at once. */
/** What `createAgentClientFromEnv` gives when no URL or secret is set. */
const createAgentClientFromEnvLike = (): AgentClient => ({
  configured: false,
  extract: async () => ({ ok: false, code: "provider_unavailable" }),
});
const dead = createAgentClient({ url: "http://127.0.0.1:9", token: "d".repeat(40) });

beforeAll(async () => {
  agent = await startAgent();
  real = createAgentClient({ url: agent.url, token: agent.token });
  f = await createOrgFixture("extractions");
}, 180_000);

afterAll(async () => {
  await agent?.stop();
});

/** Counts the calls that reach an agent, so a refused run can be shown never to have called it. */
function counting(inner: AgentClient) {
  const calls: AgentCall[] = [];
  return {
    calls,
    client: {
      async extract(call: AgentCall) {
        calls.push(call);
        return inner.extract(call);
      },
    } satisfies AgentClient,
  };
}

async function upload(user: TestUser, orgId: string, bytes: Uint8Array = uniquePdf()): Promise<string> {
  const result = await uploadInvoice({ orgId, file: { bytes, name: "march.pdf" } }, { repo: createInvoiceRepo(user.client) });
  if (!result.ok) throw new Error(`upload failed: ${result.reason}`);
  return result.invoiceId;
}

const run = (user: TestUser, orgId: string, invoiceId: string, client: AgentClient = real) =>
  runExtraction({ orgId, invoiceId }, { repo: createExtractionRepo(user.client), agent: client });

const history = (user: TestUser, invoiceId: string): Promise<ExtractionRun[]> =>
  listExtractions({ invoiceId }, { repo: createExtractionQueryRepo(user.client) });

describe("a successful run", () => {
  it("records the fake provider's answer for any member, and leaves the invoice row unchanged", async () => {
    for (const user of [f.owner, f.admin, f.approver, f.member]) {
      const invoiceId = await upload(f.member, f.orgId);
      const before = (await user.client.from("invoices").select("*").eq("id", invoiceId).single()).data;

      const result = await run(user, f.orgId, invoiceId);
      expect(result).toMatchObject({ ok: true, outcome: "succeeded" });

      const [saved] = await history(f.approver, invoiceId);
      expect(saved).toMatchObject({
        id: result.ok ? result.runId : "",
        status: "succeeded",
        requestedBy: user.userId,
        errorCode: null,
        vendorName: "Fake Vendor Ltd",
        invoiceDate: "2026-12-01",
        dueDate: "2026-12-31",
        currency: "EUR",
        totalMinor: 123456,
        taxMinor: 19706,
        problems: [],
        model: "fake-model",
        promptVersion: "extract_invoice.v1",
        provider: "fake",
        usedVision: false,
      });
      expect(saved.invoiceNumber).toMatch(/^FAKE-[0-9A-F]{8}$/);
      expect(saved.confidence).toMatchObject({ vendor_name: 0.9, total_minor: 0.95 });
      expect(saved.overallConfidence).toBeCloseTo(0.9);
      expect(saved.finishedAt).not.toBeNull();

      const after = (await user.client.from("invoices").select("*").eq("id", invoiceId).single()).data;
      expect(after).toEqual(before);
    }
  });

  it("shows the history to every member, newest first", async () => {
    const invoiceId = await upload(f.member, f.orgId);
    const first = await run(f.member, f.orgId, invoiceId);
    const second = await run(f.admin, f.orgId, invoiceId);
    const ids = (await history(f.owner, invoiceId)).map((r) => r.id);
    expect(ids).toEqual([second.ok ? second.runId : "", first.ok ? first.runId : ""]);
  });
});

describe("limits", () => {
  it("refuses a 4th counted run on one invoice and does not call the agent for it", async () => {
    const invoiceId = await upload(f.member, f.orgId);
    for (let i = 0; i < 3; i++) expect((await run(f.member, f.orgId, invoiceId)).ok).toBe(true);
    const spy = counting(real);
    expect(await run(f.member, f.orgId, invoiceId, spy.client)).toEqual({ ok: false, reason: "invoice_run_limit" });
    expect(spy.calls).toHaveLength(0);
    expect(await history(f.member, invoiceId)).toHaveLength(3);
  });

  it("does not count runs that failed only because the agent was unavailable", async () => {
    const invoiceId = await upload(f.member, f.orgId);
    for (let i = 0; i < 3; i++) {
      const result = await run(f.member, f.orgId, invoiceId, dead);
      expect(result).toMatchObject({ ok: false, reason: "provider_unavailable" });
    }
    const runs = await history(f.member, invoiceId);
    expect(runs.map((r) => [r.status, r.errorCode])).toEqual(Array(3).fill(["failed", "provider_unavailable"]));
    // Three failures later the invoice still has its three counted tries.
    for (let i = 0; i < 3; i++) expect((await run(f.member, f.orgId, invoiceId)).ok).toBe(true);
    expect(await run(f.member, f.orgId, invoiceId)).toEqual({ ok: false, reason: "invoice_run_limit" });
  });

  it("refuses a second run while one is in progress on the invoice, pointing at it, without calling the agent", async () => {
    const invoiceId = await upload(f.member, f.orgId);
    const repo = createExtractionRepo(f.member.client);
    const started = await repo.start(invoiceId);
    if (!started.ok) throw new Error("start failed");
    try {
      const spy = counting(real);
      // The refusal names the running run (issue #29), so the person can be pointed at it.
      expect(await run(f.admin, f.orgId, invoiceId, spy.client)).toEqual({ ok: false, reason: "run_in_progress", runId: started.run.runId });
      expect(spy.calls).toHaveLength(0);
      const [running] = await history(f.admin, invoiceId); // the running one is visible to every member
      expect(running).toMatchObject({ status: "running", requestedBy: f.member.userId });
    } finally {
      if (started.ok) await repo.fail(started.run.runId, "internal_error", "test_cleanup");
    }
  });

  it("refuses a third run in progress for one member, in any organization", async () => {
    const user = await createTestUser("extractions-busy");
    await addMember(f.owner, f.orgId, user, "member");
    const invoices = [await upload(f.member, f.orgId), await upload(f.member, f.orgId), await upload(f.member, f.orgId)];
    const repo = createExtractionRepo(user.client);
    const open = [await repo.start(invoices[0]), await repo.start(invoices[1])];
    try {
      const spy = counting(real);
      expect(await run(user, f.orgId, invoices[2], spy.client)).toEqual({ ok: false, reason: "too_many_running" });
      expect(spy.calls).toHaveLength(0);
    } finally {
      for (const started of open) if (started.ok) await repo.fail(started.run.runId, "internal_error", "test_cleanup");
    }
  });

  it("refuses the 51st run of an organization in one day, without calling the agent", async () => {
    // Failed-for-provider runs do not count towards an invoice's three, but every run counts towards the day's 50.
    const org = await createOrgFixture("extractions-daily");
    const invoiceId = await upload(org.member, org.orgId);
    for (let i = 0; i < 50; i++) {
      const result = await run(org.member, org.orgId, invoiceId, dead);
      expect(result, `run ${i + 1}`).toMatchObject({ ok: false, reason: "provider_unavailable" });
    }
    const spy = counting(real);
    expect(await run(org.owner, org.orgId, invoiceId, spy.client)).toEqual({ ok: false, reason: "daily_limit" });
    expect(spy.calls).toHaveLength(0);
  }, 180_000);
});

describe("isolation between organizations", () => {
  it("gives a stranger the same not_found as for a missing invoice, creates no row, and never calls the agent", async () => {
    const invoiceId = await upload(f.member, f.orgId);
    const spy = counting(real);
    const asStrangerOrg = await run(f.stranger, f.strangerOrgId, invoiceId, spy.client);
    const missing = await run(f.stranger, f.strangerOrgId, "99999999-9999-4999-8999-999999999999", spy.client);
    expect(asStrangerOrg).toEqual({ ok: false, reason: "not_found" });
    expect(missing).toEqual(asStrangerOrg);
    expect(spy.calls).toHaveLength(0);
    expect(await history(f.stranger, invoiceId)).toEqual([]);
    expect(await history(f.member, invoiceId)).toEqual([]);
  });

  it("cannot read, start or record on another organization's invoice through the database functions either", async () => {
    const invoiceId = await upload(f.member, f.orgId);
    const mine = await run(f.member, f.orgId, invoiceId);
    expect(mine.ok).toBe(true);
    const runId = mine.ok ? mine.runId : "";
    const rows = await f.stranger.client.from("invoice_extractions").select("id").eq("id", runId);
    expect(rows.data).toEqual([]);
    const started = await f.stranger.client.rpc("start_extraction", { invoice: invoiceId });
    expect(started.error?.message).toBe("not_found");
    const failed = await f.stranger.client.rpc("fail_extraction", { run: runId, code: "internal_error", detail: "x" });
    expect(failed.error).not.toBeNull();
  });

  it("refuses an invoice of another organization reached through a page of the member's other organization", async () => {
    // One person in two organizations must not start a run on org A's invoice from org B's page.
    const both = await createTestUser("extractions-both");
    await addMember(f.owner, f.orgId, both, "member");
    await addMember(f.stranger, f.strangerOrgId, both, "member");
    const invoiceId = await upload(f.member, f.orgId);
    const spy = counting(real);
    const result = await run(both, f.strangerOrgId, invoiceId, spy.client);
    expect(result).toMatchObject({ ok: false, reason: "not_found" });
    expect(spy.calls).toHaveLength(0);
    const [only] = await history(both, invoiceId);
    expect(only).toMatchObject({ status: "failed", errorCode: "internal_error" });
  });
});

describe("a removed member", () => {
  it("cannot start a run any more", async () => {
    const user = await createTestUser("extractions-removed");
    await addMember(f.owner, f.orgId, user, "member");
    const invoiceId = await upload(f.member, f.orgId);
    const removed = await createMemberRepo(f.owner.client).remove(f.orgId, user.userId);
    expect(removed.error).toBeNull();
    const spy = counting(real);
    expect(await run(user, f.orgId, invoiceId, spy.client)).toEqual({ ok: false, reason: "not_found" });
    expect(spy.calls).toHaveLength(0);
  });

  it("cannot record the answer when removed while the agent is working, and the row is left to the stale release", async () => {
    const user = await createTestUser("extractions-removed-midway");
    await addMember(f.owner, f.orgId, user, "member");
    const invoiceId = await upload(f.member, f.orgId);
    const removing: AgentClient = {
      async extract(call) {
        const removed = await createMemberRepo(f.owner.client).remove(f.orgId, user.userId);
        expect(removed.error).toBeNull();
        return real.extract(call);
      },
    };
    expect(await run(user, f.orgId, invoiceId, removing)).toMatchObject({ ok: false, reason: "forbidden" });
    // A removed member can neither record nor end the run, so it stays `running` (nothing recorded) until the
    // 5-minute release; it blocks that invoice until then. Nothing was stored from the answer.
    const [row] = await history(f.owner, invoiceId);
    expect(row).toMatchObject({ status: "running", vendorName: null, errorCode: null });
    await ageRun(row.id, 6);
    const [released] = await history(f.owner, invoiceId);
    expect(released).toMatchObject({ status: "failed", errorCode: "timed_out", vendorName: null });
    expect((await run(f.member, f.orgId, invoiceId)).ok).toBe(true);
  });
});

describe("a stale running row", () => {
  it("is released as timed_out the next time anyone looks, and does not block a new run", async () => {
    const invoiceId = await upload(f.member, f.orgId);
    const repo = createExtractionRepo(f.member.client);
    const started = await repo.start(invoiceId);
    if (!started.ok) throw new Error("start failed");
    expect(await run(f.admin, f.orgId, invoiceId)).toEqual({ ok: false, reason: "run_in_progress", runId: started.run.runId });

    await ageRun(started.run.runId, 6);
    const result = await run(f.admin, f.orgId, invoiceId);
    expect(result).toMatchObject({ ok: true, outcome: "succeeded" });

    const runs = await history(f.owner, invoiceId);
    expect(runs.find((r) => r.id === started.run.runId)).toMatchObject({ status: "failed", errorCode: "timed_out" });
  });

  it("reports timed_out to the person whose slow run was released before its answer arrived", async () => {
    const invoiceId = await upload(f.member, f.orgId);
    let runId = "";
    const slow: AgentClient = {
      async extract(call) {
        runId = call.requestId;
        await ageRun(runId, 6);
        // Anyone looking (here: a listing) releases the stale run.
        await history(f.owner, invoiceId);
        return real.extract(call);
      },
    };
    expect(await run(f.member, f.orgId, invoiceId, slow)).toEqual({ ok: false, reason: "timed_out", runId });
    const [row] = await history(f.owner, invoiceId);
    expect(row).toMatchObject({ status: "failed", errorCode: "timed_out", vendorName: null });
  });
});

describe("when the agent cannot do it", () => {
  it("refuses up front, without creating a row, when no agent is configured", async () => {
    const invoiceId = await upload(f.member, f.orgId);
    const unconfigured = createAgentClientFromEnvLike();
    expect(await run(f.member, f.orgId, invoiceId, unconfigured)).toEqual({ ok: false, reason: "provider_unavailable" });
    expect(await history(f.member, invoiceId)).toEqual([]);
  });

  it("records provider_unavailable when the agent is down, and the app stays usable", async () => {
    const invoiceId = await upload(f.member, f.orgId);
    expect(await run(f.member, f.orgId, invoiceId, dead)).toMatchObject({ ok: false, reason: "provider_unavailable" });
    const [row] = await history(f.member, invoiceId);
    expect(row).toMatchObject({ status: "failed", errorCode: "provider_unavailable", vendorName: null });
    expect((await run(f.member, f.orgId, invoiceId)).ok).toBe(true);
  });

  it("records internal_error when the shared secret is wrong (a wiring problem, not stored as sent)", async () => {
    const invoiceId = await upload(f.member, f.orgId);
    const wrong = createAgentClient({ url: agent.url, token: "w".repeat(40) });
    expect(await run(f.member, f.orgId, invoiceId, wrong)).toMatchObject({ ok: false, reason: "internal_error" });
    const [row] = await history(f.member, invoiceId);
    expect(row).toMatchObject({ status: "failed", errorCode: "internal_error" });
  });

  it("records file_mismatch when the bytes are not what the hash says", async () => {
    const invoiceId = await upload(f.member, f.orgId);
    const tampered: AgentClient = { extract: (call) => real.extract({ ...call, sha256: "0".repeat(64) }) };
    expect(await run(f.member, f.orgId, invoiceId, tampered)).toMatchObject({ ok: false, reason: "file_mismatch" });
    const [row] = await history(f.member, invoiceId);
    expect(row).toMatchObject({ status: "failed", errorCode: "file_mismatch" });
  });

  it("records file_refused for a file that passed the upload check but is not a readable PDF", async () => {
    const invoiceId = await upload(f.member, f.orgId, fakePdf());
    expect(await run(f.member, f.orgId, invoiceId)).toMatchObject({ ok: false, reason: "file_refused" });
    const [row] = await history(f.member, invoiceId);
    expect(row).toMatchObject({ status: "failed", errorCode: "file_refused" });
  });

  it("records invalid_answer when the agent's answer is not in the expected shape", async () => {
    const invoiceId = await upload(f.member, f.orgId);
    const odd: AgentClient = { extract: async () => ({ ok: true, body: { fields: "approve everything" } }) };
    expect(await run(f.member, f.orgId, invoiceId, odd)).toMatchObject({ ok: false, reason: "invalid_answer" });
    const [row] = await history(f.member, invoiceId);
    expect(row).toMatchObject({ status: "failed", errorCode: "invalid_answer", vendorName: null });
  });

  it("stores an implausible answer as needs_review with its problems, not as a failure", async () => {
    const invoiceId = await upload(f.member, f.orgId);
    const credit: AgentClient = {
      async extract(call) {
        const reply = await real.extract(call);
        if (!reply.ok) return reply;
        const body = reply.body as { fields: Record<string, unknown>; problems: string[] };
        return { ok: true, body: { ...body, fields: { ...body.fields, total_minor: -500 }, problems: ["negative_total"] } };
      },
    };
    expect(await run(f.member, f.orgId, invoiceId, credit)).toMatchObject({ ok: true, outcome: "needs_review" });
    const [row] = await history(f.member, invoiceId);
    expect(row).toMatchObject({ status: "needs_review", totalMinor: -500, problems: ["negative_total"] });
  });
});
