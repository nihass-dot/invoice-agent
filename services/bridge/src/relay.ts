// Carries work from the outbox to the workflow engine. Order matters: claim, deliver, then mark. A crash in between
// means the same work is delivered again a minute later, and delivering twice is harmless (see engine.ts).
import type { Answer, Db } from "./db.ts";
import type { Engine } from "./engine.ts";
import { pause, TimeUp, withinTime } from "./waiting.ts";

const BATCH = 10;
// A claim lasts one minute; a delivery that takes longer would overlap with the next one.
const DELIVERY_TIMEOUT_MS = 20_000;
const PING_TIMEOUT_MS = 10_000;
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

/** One round. Throws only when nothing could be claimed. */
export async function relayOnce({ db, engine, batch = BATCH, deliveryTimeoutMs = DELIVERY_TIMEOUT_MS }: Deps): Promise<RelayReport> {
  const claimed = await db.call("wf_claim_outbox", { batch });
  const results = await Promise.all(
    claimed.map(async (work) => {
      const error = await withinTime(deliver(work, engine), deliveryTimeoutMs).catch((problem: unknown) => (problem instanceof TimeUp ? "engine_timeout" : "engine_unavailable"));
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

/** Without work to deliver, a round does not notice that the engine is away. Deadlines do not pass then, so it is asked. */
const engineAnswers = (engine: Engine) =>
  withinTime(engine.ping(), PING_TIMEOUT_MS).then(
    () => true,
    () => false,
  );

/**
 * Runs until `signal` is aborted and finishes the round it is in. Never throws: with the database away it waits longer each
 * time. Calls `alive` after every round, and `healthy` only after one in which everything worked and the engine answers.
 */
export async function runRelay(deps: Deps & { pollMs: number; signal: AbortSignal; pause?: typeof pause; alive?: () => void; healthy?: () => void }): Promise<void> {
  const wait = deps.pause ?? pause;
  let failures = 0;
  while (!deps.signal.aborted) {
    try {
      const report = await relayOnce(deps);
      failures = 0;
      deps.alive?.();
      if (deps.healthy && report.failed === 0 && (await engineAnswers(deps.engine))) deps.healthy();
      if (report.claimed >= (deps.batch ?? BATCH)) continue; // there is probably more
      await wait(deps.pollMs, deps.signal);
    } catch {
      failures++;
      deps.alive?.();
      await wait(Math.min(deps.pollMs * 2 ** Math.min(failures, 10), MAX_PAUSE_MS), deps.signal);
    }
  }
}
