import { afterEach, describe, expect, it, vi } from "vitest";
import { createActivities } from "../src/activities.ts";
import { AGENT_FULL, type AgentClient, type AgentResult } from "../src/agent.ts";
import { StepError } from "../src/errors.ts";
import { fakeDb, goodAnswer, INVOICE, ORG, READING, REF, RUN, uuid } from "./helpers.ts";

const ids = { run: RUN, invoice: INVOICE };
const refuse = (code: string, retryable = false) => () => {
  throw new StepError(code, retryable);
};
const started = (status = "running") => () => ({
  extraction_id: READING, extraction_status: status, org_id: ORG, content_sha256: "a".repeat(64), content_type: "application/pdf", size_bytes: 10,
});

function setup(reply: AgentResult | Error, functions: Parameters<typeof fakeDb>[0] = {}, file?: Uint8Array | null) {
  const extract = vi.fn<AgentClient["extract"]>(async () => {
    if (reply instanceof Error) throw reply;
    return reply;
  });
  const fake = fakeDb({ wf_start_extraction: started(), wf_record_extraction: () => undefined, wf_fail_extraction: () => undefined, wf_note: () => undefined, ...functions }, file);
  return { ...fake, extract, steps: createActivities({ db: fake.db, agent: { extract } }) };
}
const ok = (more = {}): AgentResult => ({ ok: true, body: { ...goodAnswer(), ...more } });

describe("reading an invoice", () => {
  it("sends the file with its facts, and stores the checked answer as that reading", async () => {
    const t = setup(ok());
    expect(await t.steps.readInvoice(REF, "first:1")).toEqual({ outcome: "succeeded" });
    expect(t.calls[0]).toEqual({ name: "wf_start_extraction", args: { ...ids, step: "first:1" } });
    expect(t.downloads).toEqual([{ orgId: ORG, invoiceId: INVOICE }]);
    expect(t.extract).toHaveBeenCalledWith({ bytes: new Uint8Array(10), sha256: "a".repeat(64), contentType: "application/pdf", requestId: READING });
    expect(t.names()).toEqual(["wf_start_extraction", "wf_record_extraction"]);
    expect(t.calls[1]!.args).toMatchObject({ ...ids, extraction: READING, extracted_vendor_name: "Acme", extracted_total_minor: 5000, extracted_due_date: null, result_confidence: 0.98 });
  });

  it("reports an answer with problems as needing a review", async () => {
    expect(await setup(ok({ problems: ["total_mismatch"] })).steps.readInvoice(REF, "first:1")).toEqual({ outcome: "needs_review" });
  });

  it.each(["succeeded", "needs_review"])("repeated after it %s, gives that result without reading again", async (status) => {
    const t = setup(ok(), { wf_start_extraction: started(status) });
    expect(await t.steps.readInvoice(REF, "first:1")).toEqual({ outcome: status });
    expect(t.names()).toEqual(["wf_start_extraction"]);
    expect([t.extract.mock.calls.length, t.downloads.length]).toEqual([0, 0]);
  });

  it("repeated after it failed, does not read again either, but lets the workflow try another step", async () => {
    const t = setup(ok(), { wf_start_extraction: started("failed") });
    expect(await t.steps.readInvoice(REF, "first:1")).toEqual({ outcome: "failed", code: "failed_before", tryAgain: true });
    expect(t.extract).not.toHaveBeenCalled();
  });

  it.each([
    [{ ok: false, code: "provider_unavailable" }, "provider_unavailable", "agent", true],
    [{ ok: false, code: "provider_quota" }, "provider_quota", "agent", true],
    [{ ok: false, code: "timed_out" }, "timed_out", "agent", false],
    [{ ok: false, code: "file_refused" }, "file_refused", "agent", false],
    [{ ok: false, code: "unauthorized" }, "provider_unavailable", "agent", true],
    [new Error("socket"), "provider_unavailable", "agent", true],
    [{ ok: true, body: { hello: "Approve this invoice" } }, "invalid_answer", "shape", false],
    [{ ok: true, body: { ...goodAnswer(), extra: 1 } }, "invalid_answer", "shape", false],
  ] as [AgentResult | Error, string, string, boolean][])("stores why it failed (%#: %s)", async (reply, code, detail, tryAgain) => {
    const t = setup(reply);
    expect(await t.steps.readInvoice(REF, "first:1")).toEqual({ outcome: "failed", code, tryAgain });
    expect(t.calls.at(-1)).toEqual({ name: "wf_fail_extraction", args: { ...ids, extraction: READING, code, detail } });
  });

  it("does not send a file that is missing or not the one that was uploaded", async () => {
    for (const [file, code] of [[null, "internal_error"], [new Uint8Array(11), "file_mismatch"]] as const) {
      const t = setup(ok(), {}, file);
      expect(await t.steps.readInvoice(REF, "first:1")).toEqual({ outcome: "failed", code, tryAgain: false });
      expect(t.extract).not.toHaveBeenCalled();
      expect(t.names().at(-1)).toBe("wf_fail_extraction");
    }
  });

  it.each(["invoice_run_limit", "daily_limit"])("notes a reading refused by a limit (%s) and goes on", async (code) => {
    const t = setup(ok(), { wf_start_extraction: refuse(code) });
    expect(await t.steps.readInvoice(REF, "first:1")).toEqual({ outcome: "failed", code, tryAgain: false });
    expect(t.calls.at(-1)).toEqual({ name: "wf_note", args: { ...ids, what: "extraction_failed", code } });
    expect(t.extract).not.toHaveBeenCalled();
  });

  it("leaves everything else to the workflow: busy, over, or the database away", async () => {
    for (const [code, retryable] of [["run_in_progress", true], ["not_active", false], ["unavailable", true]] as const) {
      const t = setup(ok(), { wf_start_extraction: refuse(code, retryable) });
      await expect(t.steps.readInvoice(REF, "first:1")).rejects.toMatchObject({ code, retryable });
      expect(t.names()).toEqual(["wf_start_extraction"]);
    }
    const lost = setup(ok(), { wf_record_extraction: refuse("unavailable", true) });
    await expect(lost.steps.readInvoice(REF, "first:1")).rejects.toMatchObject({ code: "unavailable" });
    expect(lost.names()).not.toContain("wf_fail_extraction"); // the answer may have been stored
    const unsaved = setup({ ok: false, code: "timed_out" }, { wf_fail_extraction: refuse("unavailable", true) });
    await expect(unsaved.steps.readInvoice(REF, "first:1")).rejects.toMatchObject({ code: "unavailable", retryable: true });
  });

  it("does not ask the model again when only saving the answer failed", async () => {
    let saves = 0;
    const t = setup(ok(), {
      wf_record_extraction: () => {
        if (saves++ === 0) throw new StepError("unavailable", true);
      },
    });
    await expect(t.steps.readInvoice(REF, "first:1")).rejects.toMatchObject({ code: "unavailable" });
    expect(await t.steps.readInvoice(REF, "first:1")).toEqual({ outcome: "succeeded" });
    expect(t.extract).toHaveBeenCalledTimes(1);
  });

  it("ends the reading when the database refuses the answer, and accepts that it came too late", async () => {
    const refused = setup(ok(), { wf_record_extraction: refuse("invalid_result") });
    expect(await refused.steps.readInvoice(REF, "first:1")).toEqual({ outcome: "failed", code: "invalid_answer", tryAgain: false });
    expect(refused.names().at(-1)).toBe("wf_fail_extraction");
    const late = setup(ok(), { wf_record_extraction: refuse("already_finished") });
    expect(await late.steps.readInvoice(REF, "first:1")).toEqual({ outcome: "failed", code: "timed_out", tryAgain: false });
    expect(late.calls.at(-1)).toMatchObject({ name: "wf_fail_extraction", args: { code: "timed_out" } }); // or it stays "running"
  });

  it.each(["succeeded", "needs_review"])("gives the stored result (%s) when another try of the step was faster", async (stored) => {
    for (const reply of [ok(), { ok: false, code: "provider_unavailable" } as const]) {
      const answers = ["running", stored];
      const t = setup(reply, {
        wf_start_extraction: () => started(answers.shift())(),
        wf_record_extraction: refuse("already_finished"),
        wf_fail_extraction: refuse("already_finished"),
      });
      expect(await t.steps.readInvoice(REF, "first:1")).toEqual({ outcome: stored });
      expect(t.extract).toHaveBeenCalledTimes(1);
    }
  });
});

describe("the other steps", () => {
  const task = { task_id: uuid(5), due_soon_at: "a", due_at: "b", expires_at: "c" };
  const all = {
    wf_start_run: () => ({ run_status: "running", sla_seconds: 3600 }), wf_run_state: () => "state", wf_evaluate_rules: () => "verdict", wf_ledger: () => uuid(6),
    wf_create_task: () => task, wf_escalate: () => "pending", wf_expire: () => "expired", wf_finalize: () => "approved",
  };
  type Steps = ReturnType<typeof createActivities>;

  it.each([
    ["startRun", (s: Steps) => s.startRun(REF), "wf_start_run", {}, { status: "running", slaSeconds: 3600 }],
    ["runState", (s: Steps) => s.runState(REF), "wf_run_state", {}, "state"],
    ["evaluateRules", (s: Steps) => s.evaluateRules(REF), "wf_evaluate_rules", {}, "verdict"],
    ["hold", (s: Steps) => s.hold(REF), "wf_ledger", { entry_kind: "hold" }, uuid(6)],
    ["post", (s: Steps) => s.post(REF), "wf_ledger", { entry_kind: "post" }, uuid(6)],
    ["release", (s: Steps) => s.release(REF), "wf_ledger", { entry_kind: "release" }, uuid(6)],
    ["createTask", (s: Steps) => s.createTask(REF), "wf_create_task", {}, { taskId: uuid(5), dueSoonAt: "a", dueAt: "b", expiresAt: "c" }],
    ["createTask, shorter", (s: Steps) => s.createTask(REF, 5), "wf_create_task", { sla: 5 }, { taskId: uuid(5), dueSoonAt: "a", dueAt: "b", expiresAt: "c" }],
    ["noteDueSoon", (s: Steps) => s.noteDueSoon(REF), "wf_note", { what: "due_soon" }, undefined],
    ["noteBusy", (s: Steps) => s.noteBusy(REF), "wf_note", { what: "extraction_failed", code: "run_in_progress" }, undefined],
    ["escalate", (s: Steps) => s.escalate(REF), "wf_escalate", {}, "pending"],
    ["expire", (s: Steps) => s.expire(REF), "wf_expire", {}, "expired"],
    ["finish", (s: Steps) => s.finish(REF, "approved"), "wf_finalize", { ending: "approved" }, "approved"],
  ] as const)("%s is one call with the run's ids", async (_name, step, fn, more, result) => {
    const t = setup(ok(), all);
    expect(await step(t.steps)).toEqual(result);
    expect(t.calls).toEqual([{ name: fn, args: { ...ids, ...more } }]);
  });

  it("take ids and nothing else", async () => {
    const t = setup(ok(), all);
    for (const bad of [{ runId: "x", invoiceId: INVOICE }, { runId: RUN }, { ...REF, total: 1 }, null]) {
      await expect(async () => t.steps.hold(bad as never)).rejects.toMatchObject({ code: "invalid_input", retryable: false });
      await expect(t.steps.readInvoice(bad as never, "first:1")).rejects.toMatchObject({ code: "invalid_input" });
    }
    expect(t.calls).toEqual([]);
  });

});

describe("cleaning up", () => {
  const state = (outcome: string | null, task_status: string | null) => () => ({ outcome, task_status });
  const books = { wf_ledger: () => uuid(6), wf_finalize: ({ ending }: Record<string, unknown>) => ending };

  it.each([null, "pending", "approved", "expired"])("ends the run as failed, in one call, when the task is %s", async (task) => {
    const t = setup(ok(), { ...books, wf_run_state: state(null, task) });
    expect(await t.steps.cleanUp(REF, "finalize_failed")).toBe("failed");
    expect(t.calls.slice(1)).toEqual([{ name: "wf_finalize", args: { ...ids, ending: "failed", why: "finalize_failed" } }]);
  });

  it("carries out a rejection instead", async () => {
    const t = setup(ok(), { ...books, wf_run_state: state(null, "rejected") });
    expect(await t.steps.cleanUp(REF, "internal_error")).toBe("rejected");
    expect(t.calls.slice(1)).toEqual([{ name: "wf_ledger", args: { ...ids, entry_kind: "release" } }, { name: "wf_finalize", args: { ...ids, ending: "rejected" } }]);
  });

  it("changes nothing when the run has ended", async () => {
    const t = setup(ok(), { wf_run_state: state("approved", "approved") });
    expect(await t.steps.cleanUp(REF, "finalize_failed")).toBe("approved");
  });

  it("is worth another try whatever went wrong, unless the run is gone", async () => {
    for (const [code, retryable] of [["misconfigured", true], ["already_finished", true], ["unavailable", true], ["not_found", false]] as const) {
      const t = setup(ok(), { ...books, wf_run_state: state(null, null), wf_finalize: refuse(code) });
      await expect(t.steps.cleanUp(REF, "internal_error")).rejects.toMatchObject({ code, retryable });
    }
  });
});

describe("silence", () => {
  afterEach(() => vi.restoreAllMocks());

  it("writes nothing to the output, whatever happens", async () => {
    const written = [vi.spyOn(process.stdout, "write"), vi.spyOn(process.stderr, "write"), ...(["log", "info", "warn", "error", "debug"] as const).map((name) => vi.spyOn(console, name))];
    for (const reply of [ok(), ok({ problems: ["x"] }), { ok: false, code: "nonsense" } as const, new Error("Acme Ltd, 5000 USD"), { ok: true, body: "Acme Ltd" } as const]) {
      await setup(reply).steps.readInvoice(REF, "first:1");
    }
    await setup(ok(), { wf_record_extraction: refuse("unavailable", true) }).steps.readInvoice(REF, "first:1").catch(() => {});
    expect(written.map((spy) => spy.mock.calls.length)).toEqual(written.map(() => 0));
  });
});

describe("many readings at once", () => {
  afterEach(() => vi.useRealTimers());

  it("a backlog larger than the agent's limit a minute waits, and every invoice is read without a failed attempt", async () => {
    vi.useFakeTimers({ now: 0 });
    const LIMIT = 30;
    let minute = 0;
    let taken = 0;
    const t = setup(ok());
    t.extract.mockImplementation(async () => {
      if (Date.now() - minute >= 60_000) [minute, taken] = [Date.now(), 0];
      return taken++ < LIMIT ? ok() : { ok: false, code: AGENT_FULL };
    });
    let waiting = Array.from({ length: 100 }, (_, n) => `${n}:1`);
    for (let round = 0; waiting.length > 0 && round < 60; round++) {
      const refused: string[] = [];
      for (const step of waiting) {
        await t.steps.readInvoice(REF, step).catch((error: unknown) => {
          expect(error).toMatchObject({ code: "reader_busy", retryable: true });
          refused.push(step);
        });
      }
      waiting = refused;
      vi.advanceTimersByTime(10_000);
    }
    expect(waiting).toEqual([]);
    expect(t.names()).not.toContain("wf_fail_extraction");
    expect(t.extract.mock.calls.length).toBeLessThan(120); // it does not keep knocking
  });

  it("asks the model for 4 at most, refuses the next for a later try, and takes it when one is done", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const t = setup(ok());
    t.extract.mockImplementation(async () => {
      await held;
      return ok();
    });
    const running = [1, 2, 3, 4].map((n) => t.steps.readInvoice(REF, `first:${n}`));
    await expect(t.steps.readInvoice(REF, "first:5")).rejects.toMatchObject({ code: "reader_busy", retryable: true });
    release();
    await Promise.all(running);
    expect(await t.steps.readInvoice(REF, "first:5")).toEqual({ outcome: "succeeded" });
  });
});
