// Getting one usable reading: which failures are worth another try, how long to wait, and when to give up. No clock or
// timer of its own, so it can be tested without an engine.
export type ReadingResult = { outcome: "succeeded" | "needs_review" } | { outcome: "failed"; code: string; tryAgain: boolean };

/** `busy`: somebody else's reading of this invoice is still running (it ends within 5 minutes). */
export type ReadingSteps = {
  read: (step: string) => Promise<ReadingResult | "busy">;
  noteBusy: () => Promise<unknown>;
  sleep: (ms: number) => Promise<unknown>;
  now: () => number;
};

/** The waits between attempts. One attempt more than there are waits: 3 in all (plan step 2). */
const WAITS_MS = [10_000, 60_000];
const BUSY_WAIT_MS = 10_000;
/** A reading counts as over after 5 minutes; the rest is for the last look. */
const BUSY_LIMIT_MS = 5 * 60_000 + BUSY_WAIT_MS;

/** Ends when there is a result, or when there is no point in trying further. The rules then see what there is. */
export async function readUntilDone(name: string, steps: ReadingSteps, scale = 1): Promise<void> {
  const giveUpAt = steps.now() + BUSY_LIMIT_MS * scale;
  let attempt = 1;
  for (;;) {
    const result = await steps.read(`${name}:${attempt}`);
    if (result === "busy") {
      if (steps.now() >= giveUpAt) {
        await steps.noteBusy();
        return;
      }
      await steps.sleep(BUSY_WAIT_MS * scale);
      continue; // the same step: it has not started yet
    }
    const wait = WAITS_MS[attempt - 1];
    if (result.outcome !== "failed" || !result.tryAgain || wait === undefined) return;
    await steps.sleep(wait * scale);
    attempt++;
  }
}
