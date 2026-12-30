// Carries work from the outbox to the workflow engine. Order matters: claim, deliver, then mark. A crash in between
// means the same work is delivered again a minute later, and delivering twice is harmless (see engine.ts).
import type { Answer, Db } from "./db.ts";
import type { Engine } from "./engine.ts";

const BATCH = 10;
// A claim lasts one minute; a delivery that takes longer would overlap with the next one.
const DELIVERY_TIMEOUT_MS = 20_000;
const MAX_PAUSE_MS = 60_000;

type Work = Answer<"wf_claim_outbox">[number];
type Deps = { db: Db; engine: Engine; batch?: number; deliveryTimeoutMs?: number };
export type RelayReport = { claimed: number; delivered: number; failed: number };

/** Null when delivered, otherwise a fixed word for `last_error_code`. */
async function deliver(work: Work, engine: Engine): Promise<string | null> {
  if (work.kind === "start_run") {
    await engine.start(work.workflow_id, { runId: work.run_id, orgId: work.org_id, invoiceId: work.invoice_id });
    return null; // started now, or by an earlier delivery
  }
  if (work.kind === "signal_decision" && !work.decision_id) return "invalid_work";
  const reply = await engine.signal(
    work.workflow_id,
    work.kind === "signal_decision" ? { name: "decision", decisionId: work.decision_id! } : { name: "re_extract", requestId: work.outbox_id },
  );
  return reply === "delivered" ? null : "no_workflow";
}

async function withinTime(task: Promise<string | null>, ms: number): Promise<string | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve("engine_timeout"), ms);
  });
  try {
    return await Promise.race([task, late]);
  } catch {
    return "engine_unavailable";
  } finally {
    clearTimeout(timer);
  }
}

/** One round. Throws only when nothing could be claimed. */
export async function relayOnce({ db, engine, batch = BATCH, deliveryTimeoutMs = DELIVERY_TIMEOUT_MS }: Deps): Promise<RelayReport> {
  const claimed = await db.call("wf_claim_outbox", { batch });
  const results = await Promise.all(
    claimed.map(async (work) => {
      const error = await withinTime(deliver(work, engine), deliveryTimeoutMs);
      try {
        await db.call("wf_mark_delivered", error ? { outbox: work.outbox_id, error } : { outbox: work.outbox_id });
      } catch {
        return false; // not marked: the claim runs out and the work comes back
      }
      return error === null;
    }),
  );
  const delivered = results.filter(Boolean).length;
  return { claimed: claimed.length, delivered, failed: claimed.length - delivered };
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });

/** Runs until `signal` is aborted and finishes the round it is in. Never throws: with the database away it waits longer each time. */
export async function runRelay(deps: Deps & { pollMs: number; signal: AbortSignal; pause?: typeof pause }): Promise<void> {
  const wait = deps.pause ?? pause;
  let failures = 0;
  while (!deps.signal.aborted) {
    try {
      const report = await relayOnce(deps);
      failures = 0;
      if (report.claimed >= (deps.batch ?? BATCH)) continue; // there is probably more
      await wait(deps.pollMs, deps.signal);
    } catch {
      failures++;
      await wait(Math.min(deps.pollMs * 2 ** Math.min(failures, 10), MAX_PAUSE_MS), deps.signal);
    }
  }
}
