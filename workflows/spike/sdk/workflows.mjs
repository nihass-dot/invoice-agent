// The SDK fallback: the same flow as approve.zigflow.yaml, plus what Zigflow could not express safely.
// Runs in Temporal's sandbox: no clock, randomness or network of its own.
import { condition, defineSignal, proxyActivities, setHandler } from "@temporalio/workflow";

const { call } = proxyActivities({
  startToCloseTimeout: "5s",
  retry: { initialInterval: "200ms", maximumAttempts: 3 },
});
const { call: callUntilDone } = proxyActivities({ startToCloseTimeout: "5s", retry: { initialInterval: "200ms" } });

export const decisionSignal = defineSignal("decision");

export async function sdkApprove({ id, slaSeconds }) {
  // Inside a workflow Date.now() is replayed, not read. Deadlines are fixed here once: a timer that starts after the
  // previous step would drift by every crash and retry before it.
  const started = Date.now();
  let decision;
  // First decision wins. Registered before the first wait, so an early signal is kept too.
  setHandler(decisionSignal, (signal) => {
    decision ??= signal.decision;
  });

  const { route } = await call("read", id);
  if (route !== "auto_approve") {
    const decided = () => decision !== undefined;
    const decidedBy = async (seconds) => {
      const left = started + seconds * 1000 - Date.now();
      return decided() || (left > 0 && (await condition(decided, left)));
    };
    if (!(await decidedBy(slaSeconds / 2))) await call("due-soon", id);
    if (!(await decidedBy(slaSeconds))) await call("escalate", id);
    if (!(await decidedBy(slaSeconds * 3))) {
      await call("expire", id);
      decision = "expired";
    }
    if (decision !== "approved") {
      await callUntilDone("release", id);
      return { outcome: decision };
    }
  }

  try {
    await call("post", id);
    await call("finalize", id);
    return { outcome: "approved" };
  } catch {
    await callUntilDone("release", id);
    return { outcome: "needs_attention" };
  }
}
