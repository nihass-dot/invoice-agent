import { describe, expect, it, vi } from "vitest";
import { StepError } from "../src/errors.ts";
import { reconcileOnce, runReconciler } from "../src/reconcile.ts";
import { fakeDb, fakeEngine, ORG, uuid } from "./helpers.ts";

const run = (n: number) => ({ run_id: uuid(1000 + n), org_id: ORG, invoice_id: uuid(5000 + n), workflow_id: `w${n}` });

/** `count` active runs, all with a running workflow. */
async function setup(count: number) {
  const runs = Array.from({ length: count }, (_, n) => run(n));
  const { db, calls } = fakeDb({
    wf_active_runs: ({ after_run, batch }) => runs.filter((r) => !after_run || r.run_id > (after_run as string)).slice(0, batch as number),
  });
  const { engine, workflows, ended } = fakeEngine();
  for (const r of runs) await engine.start(r.workflow_id, { runId: r.run_id, orgId: ORG, invoiceId: r.invoice_id });
  const cleanUp = vi.fn(async () => "failed" as const);
  return { deps: { db, engine, cleanUp }, calls, workflows, ended, cleanUp };
}

describe("finding runs whose workflow is gone", () => {
  it("leaves a running one alone, starts a forgotten one again and ends a stopped one", async () => {
    const t = await setup(3);
    t.workflows.delete("w1");
    t.ended.add("w2");
    expect(await reconcileOnce(t.deps)).toEqual({ checked: 3, restarted: 1, ended: 1, failed: 0 });
    expect(t.workflows.get("w1")!.input).toEqual({ runId: run(1).run_id, orgId: ORG, invoiceId: run(1).invoice_id });
    expect(t.cleanUp.mock.calls).toEqual([[{ runId: run(2).run_id, invoiceId: run(2).invoice_id }, "internal_error"]]);
  });

  it("looks at every page", async () => {
    const t = await setup(120);
    t.ended.add("w119");
    expect(await reconcileOnce(t.deps)).toEqual({ checked: 120, restarted: 0, ended: 1, failed: 0 });
    expect(t.calls).toHaveLength(3);
  });

  it("goes on after one that fails, and touches nothing when the engine does not answer", async () => {
    const t = await setup(2);
    t.ended.add("w0").add("w1");
    t.cleanUp.mockRejectedValueOnce(new StepError("unavailable", true));
    expect(await reconcileOnce(t.deps)).toEqual({ checked: 2, restarted: 0, ended: 1, failed: 1 });

    for (const look of [async () => Promise.reject(new Error("away")), () => new Promise<never>(() => {})]) {
      const away = await setup(60);
      const start = vi.fn();
      const report = await reconcileOnce({ ...away.deps, engine: { ...away.deps.engine, look, start }, timeoutMs: 20 });
      expect(report).toEqual({ checked: 50, restarted: 0, ended: 0, failed: 50 }); // and no second page
      expect(start).not.toHaveBeenCalled();
      expect(away.cleanUp).not.toHaveBeenCalled();
    }
  });

  it("works in rounds until it is told to stop, also when the database is away", async () => {
    const t = await setup(1);
    const stop = new AbortController();
    const waits: number[] = [];
    let rounds = 0;
    const db = { ...t.deps.db, call: async () => (rounds++, Promise.reject(new StepError("unavailable", true))) } as never;
    await runReconciler({ ...t.deps, db, everyMs: 7, signal: stop.signal, pause: async (ms) => {
      waits.push(ms);
      if (waits.length === 3) stop.abort();
    } });
    expect([waits, rounds]).toEqual([[7, 7, 7], 2]);
  });
});
