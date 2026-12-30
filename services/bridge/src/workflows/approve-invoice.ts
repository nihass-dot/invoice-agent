// The approval workflow (spec 004). It only waits and puts steps in order: every fact and every rule is in the database,
// and it is told ids only, because everything it is told or answers is kept in the engine's history.
// Runs in Temporal's sandbox: no network, and a clock that is replayed.
import { ActivityFailure, ApplicationFailure, condition, defineSignal, proxyActivities, setHandler, sleep } from "@temporalio/workflow";
import type { Activities } from "../activities.ts";
import type { WorkflowInput } from "../engine.ts";
import { readUntilDone } from "./reading.ts";

/** A hint to look in the database. What it carries is not used: a signal alone never decides anything. */
export const decisionSignal = defineSignal<[{ decisionId: string }]>("decision");

const retry = { initialInterval: "1s", backoffCoefficient: 2, maximumInterval: "1m" } as const;

// A step is tried until it works or says that trying again is pointless, so an outage only makes a run wait.
const steps = proxyActivities<Activities>({ startToCloseTimeout: "30s", retry });
// Longest case: 45 s for the agent and 10 s for each of 5 other calls. "Busy" is waited for here, with an end.
const { readInvoice } = proxyActivities<Activities>({
  startToCloseTimeout: "110s",
  retry: { ...retry, nonRetryableErrorTypes: ["run_in_progress"] },
});

const isBusy = (error: unknown) =>
  error instanceof ActivityFailure && error.cause instanceof ApplicationFailure && error.cause.type === "run_in_progress";

export async function approveInvoice(input: WorkflowInput): Promise<string> {
  const ref = { runId: input.runId, invoiceId: input.invoiceId };
  let told = true; // look once without being told: a workflow started again may have missed the signal
  // Before the first wait, so that an early signal is not lost.
  setHandler(decisionSignal, () => {
    told = true;
  });

  // A workflow started again after its run has ended does nothing.
  const { status } = await steps.startRun(ref);
  if (status === "completed" || status === "needs_attention") return "already_finished";

  // Started again after the rules have decided: no new reading. A person may be looking at the one there is, and once they
  // have answered the database refuses another. Every step after this one answers with what it did the first time.
  if ((await steps.runState(ref)).rules_decision === null) {
    await readUntilDone(
      "first",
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
  }

  const { decision } = await steps.evaluateRules(ref);
  await steps.hold(ref);
  if (decision === "auto_approve") {
    await steps.post(ref);
    return steps.finish(ref, "approved");
  }

  await steps.createTask(ref);
  for (;;) {
    await condition(() => told); // deadlines come with task T6
    told = false;
    const { task_status: answer } = await steps.runState(ref);
    if (answer === "approved") {
      await steps.post(ref);
      return steps.finish(ref, "approved");
    }
    if (answer === "rejected" || answer === "expired") {
      await steps.release(ref);
      return steps.finish(ref, answer);
    }
  }
}
