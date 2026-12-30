// The approval workflow (spec 004). It only waits and puts steps in order: every fact and every rule is in the database,
// and it is told ids only, because everything it is told or answers is kept in the engine's history.
// Runs in Temporal's sandbox: no network, and a clock that is replayed.
import { ActivityFailure, ApplicationFailure, condition, defineSignal, isCancellation, proxyActivities, setHandler, sleep } from "@temporalio/workflow";
import type { Activities } from "../activities.ts";
import type { WorkflowInput } from "../engine.ts";
import { readUntilDone } from "./reading.ts";

/** A hint to look in the database. What it carries is not used: a signal alone never decides anything. */
export const decisionSignal = defineSignal<[{ decisionId: string }]>("decision");

/** Somebody asked for another reading. The id names it, so that a request delivered twice is read once. */
export const reExtractSignal = defineSignal<[{ requestId: string }]>("re_extract");

const retry = { initialInterval: "1s", backoffCoefficient: 2, maximumInterval: "1m" } as const;

// A step is tried until it works or says that trying again is pointless, so an outage only makes a run wait.
const steps = proxyActivities<Activities>({ startToCloseTimeout: "30s", retry });
// Longest case: 45 s for the agent and 10 s for each of 5 other calls. "Busy" is waited for here, with an end.
const { readInvoice } = proxyActivities<Activities>({
  startToCloseTimeout: "110s",
  retry: { ...retry, nonRetryableErrorTypes: ["run_in_progress"] },
});

// Undoing is tried until it works, however long that takes.
const { cleanUp } = proxyActivities<Pick<Activities, "cleanUp">>({ startToCloseTimeout: "1m", retry: { ...retry, maximumInterval: "10m" } });

const isBusy = (error: unknown) =>
  error instanceof ActivityFailure && error.cause instanceof ApplicationFailure && error.cause.type === "run_in_progress";

export async function approveInvoice(input: WorkflowInput): Promise<string> {
  const progress = { approving: false };
  try {
    return await decideAndCarryOut(input, progress);
  } catch (error) {
    // Cancelled by hand: ends at once (no new step can begin), and the reconciler cleans up. Anything else that is not a step
    // is a mistake in here, which the engine keeps trying, so that a corrected version carries on.
    if (!(error instanceof ActivityFailure)) throw error;
    // The database said no to this run, for good. A fault of the bridge itself, like a wrong key, does not get here.
    return await cleanUp({ runId: input.runId, invoiceId: input.invoiceId }, progress.approving ? "finalize_failed" : "internal_error");
  }
}

async function decideAndCarryOut(input: WorkflowInput, progress: { approving: boolean }): Promise<string> {
  const ref = { runId: input.runId, invoiceId: input.invoiceId };
  const approve = async () => {
    progress.approving = true;
    await steps.post(ref);
    return steps.finish(ref, "approved");
  };
  let told = true; // look once without being told: a workflow started again may have missed the signal
  const requests: string[] = [];
  const known = new Set<string>();
  // Before the first wait, so that an early signal is not lost.
  setHandler(decisionSignal, () => {
    told = true;
  });
  setHandler(reExtractSignal, (request) => {
    const id = request?.requestId;
    if (!id || known.has(id)) return;
    known.add(id);
    requests.push(id);
  });

  const read = (name: string) =>
    readUntilDone(
      name,
      {
        read: (step) =>
          readInvoice(ref, step).catch((error: unknown) => {
            if (isBusy(error)) return "busy" as const;
            throw error;
          }),
        noteBusy: () => steps.noteBusy(ref),
        sleep,
        now: () => Date.now(),
      },
      input.timeScale,
    );

  // A workflow started again after its run has ended does nothing.
  const { status, slaSeconds } = await steps.startRun(ref);
  if (status === "completed" || status === "needs_attention") return "already_finished";

  // Started again after the rules have decided: no new reading. A person may be looking at the one there is, and once they
  // have answered the database refuses another. Every step after this one answers with what it did the first time.
  if ((await steps.runState(ref)).rules_decision === null) {
    await read("first");
  }

  const { decision } = await steps.evaluateRules(ref);
  await steps.hold(ref);
  if (decision === "auto_approve") return approve();

  // A shorter clock in tests and demos only. The database keeps the times, so the page and this wait agree on them.
  const scale = input.timeScale ?? 1;
  const task = await steps.createTask(ref, scale === 1 ? undefined : Math.max(1, Math.floor(slaSeconds * scale)));
  // Fixed once, as moments and not as waits after each other: nothing that happens meanwhile moves them.
  const deadlines = [
    { at: Date.parse(task.dueSoonAt), act: () => steps.noteDueSoon(ref) },
    { at: Date.parse(task.dueAt), act: () => steps.escalate(ref) },
    { at: Date.parse(task.expiresAt), act: () => steps.expire(ref) },
  ];

  void repeatReadings(requests, read);

  for (;;) {
    const next = deadlines[0];
    if (!next) await condition(() => told);
    else if (!told && !(await condition(() => told, Math.max(1, next.at - Date.now())))) {
      deadlines.shift();
      await next.act();
      // Expired now, or somebody was faster: the database says which.
      if (deadlines.length === 0) told = true;
      continue;
    }
    told = false;
    const { task_status: answer } = await steps.runState(ref);
    if (answer === "approved") return approve();
    if (answer === "rejected" || answer === "expired") {
      await steps.release(ref);
      return steps.finish(ref, answer);
    }
  }
}

/**
 * Beside the wait, never in its way: a slow reading holds up no deadline and no decision. One that fails changes nothing for
 * the person, who still has the earlier one; the database keeps its failure on the timeline. Ends with the workflow.
 */
async function repeatReadings(requests: string[], read: (name: string) => Promise<void>): Promise<void> {
  for (;;) {
    try {
      await condition(() => requests.length > 0);
      await read(requests.shift()!);
    } catch (error) {
      if (isCancellation(error)) return; // the whole workflow was cancelled; nobody else would catch this
      if (!(error instanceof ActivityFailure)) throw error;
    }
  }
}
