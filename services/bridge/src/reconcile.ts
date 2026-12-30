// Finds runs whose workflow is gone, so that none waits for ever (plan step 9). The relay cannot see this: its work was
// delivered. Both answers may be repeated, and both leave a run alone that has ended meanwhile.
import type { Activities } from "./activities.ts";
import type { Answer, Db } from "./db.ts";
import type { Engine } from "./engine.ts";
import { pause, withinTime } from "./waiting.ts";

const PAGE = 50;
const LOOK_TIMEOUT_MS = 20_000;

type Run = Answer<"wf_active_runs">[number];
type Deps = { db: Db; engine: Engine; cleanUp: Activities["cleanUp"]; timeoutMs?: number };
export type ReconcileReport = { checked: number; restarted: number; ended: number; failed: number };

async function settle(run: Run, { engine, cleanUp }: Deps): Promise<"fine" | "restarted" | "ended"> {
  const found = await engine.look(run.workflow_id);
  if (found === "running") return "fine";
  if (found === "missing") {
    // The engine lost it (its data is gone, or it was never there). Nothing went wrong with the run itself, and a workflow
    // started again carries on from what the database knows, with the same deadlines.
    await engine.start(run.workflow_id, { runId: run.run_id, orgId: run.org_id, invoiceId: run.invoice_id });
    return "restarted";
  }
  // Stopped by hand, or broken in a way it could not clean up after. Its id is used up, so it cannot be started again.
  await cleanUp({ runId: run.run_id, invoiceId: run.invoice_id }, "internal_error");
  return "ended";
}

/** Looks at every active run once. Throws only when the list cannot be read. */
export async function reconcileOnce(deps: Deps, signal?: AbortSignal): Promise<ReconcileReport> {
  const report: ReconcileReport = { checked: 0, restarted: 0, ended: 0, failed: 0 };
  let last: string | undefined;
  while (!signal?.aborted) {
    const runs = await deps.db.call("wf_active_runs", { batch: PAGE, ...(last ? { after_run: last } : {}) });
    const results = await Promise.all(runs.map((run) => withinTime(settle(run, deps), deps.timeoutMs ?? LOOK_TIMEOUT_MS).catch(() => "failed" as const)));
    report.checked += runs.length;
    for (const result of results) if (result !== "fine") report[result]++;
    // Nothing worked: the engine or the database is away. The next round is soon enough for the rest.
    if (runs.length < PAGE || results.every((result) => result === "failed")) break;
    last = runs.at(-1)!.run_id;
  }
  return report;
}

/** Runs until `signal` is aborted and finishes the page it is at. Never throws: what did not work is tried in the next round. */
export async function runReconciler(deps: Deps & { everyMs: number; signal: AbortSignal; pause?: typeof pause }): Promise<void> {
  const wait = deps.pause ?? pause;
  for (;;) {
    await wait(deps.everyMs, deps.signal);
    if (deps.signal.aborted) return;
    await reconcileOnce(deps, deps.signal).catch(() => {});
  }
}
