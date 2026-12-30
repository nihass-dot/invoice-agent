import { describe, expect, it } from "vitest";
import { readUntilDone, type ReadingResult } from "../src/workflows/reading.ts";

const down: ReadingResult = { outcome: "failed", code: "provider_unavailable", tryAgain: true };

/** Runs with a clock that only moves when something sleeps. The last answer repeats. */
async function run(answers: (ReadingResult | "busy")[], scale?: number) {
  const seen = { steps: [] as string[], waits: [] as number[], noted: 0 };
  let now = 1_000_000;
  await readUntilDone(
    "first",
    {
      read: async (step) => {
        seen.steps.push(step);
        return answers.length > 1 ? answers.shift()! : answers[0]!;
      },
      noteBusy: async () => void seen.noted++,
      sleep: async (ms) => {
        seen.waits.push(ms);
        now += ms;
      },
      now: () => now,
    },
    scale,
  );
  return seen;
}

describe("getting one usable reading", () => {
  it.each([
    [{ outcome: "succeeded" }],
    [{ outcome: "needs_review" }],
    [{ outcome: "failed", code: "invalid_answer", tryAgain: false }],
  ] as [ReadingResult][])("reads once when another try is pointless: %j", async (answer) => {
    expect(await run([answer])).toEqual({ steps: ["first:1"], waits: [], noted: 0 });
  });

  it("tries a provider that is down 3 times, each time as a new step and after a longer wait", async () => {
    expect(await run([down])).toEqual({ steps: ["first:1", "first:2", "first:3"], waits: [10_000, 60_000], noted: 0 });
  });

  it("stops as soon as it works", async () => {
    expect((await run([down, { outcome: "succeeded" }])).steps).toEqual(["first:1", "first:2"]);
  });

  it("waits for somebody else's reading with the same step, and that is no attempt", async () => {
    const seen = await run(["busy", "busy", down, { outcome: "succeeded" }]);
    expect(seen).toEqual({ steps: ["first:1", "first:1", "first:1", "first:2"], waits: [10_000, 10_000, 10_000], noted: 0 });
  });

  it("gives up on it after 5 minutes, and says so once", async () => {
    const seen = await run(["busy"]);
    expect(seen.waits.reduce((a, b) => a + b, 0)).toBe(310_000);
    expect(seen.noted).toBe(1);
    expect(new Set(seen.steps)).toEqual(new Set(["first:1"]));
  });

  it("waits less when the time scale says so", async () => {
    expect((await run([down], 0.01)).waits).toEqual([100, 600]);
  });
});
