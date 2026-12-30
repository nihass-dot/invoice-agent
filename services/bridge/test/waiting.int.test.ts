// The wait for a person, on a real Temporal server but with stand-ins for the steps, so that a step can be held open,
// fail, or be watched. What the database does with them is in workflow.int.test.ts.
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { ApplicationFailure } from "@temporalio/activity";
import { Client, Connection } from "@temporalio/client";
import { NativeConnection, Worker } from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Activities, Reading } from "../src/activities.ts";
import { quietRuntime } from "../src/worker.ts";
import { startTemporal, stopAll, until } from "./local.ts";

const QUEUE = "waiting";
type Task = "pending" | "approved" | "rejected" | "expired";
type Case = {
  /** Seconds after the task was made. */
  soon: number; due: number; expires: number;
  task: Task; created: number; done: { step: string; at: number }[]; slaAsked?: number;
  reading: (step: string) => Promise<Reading>;
  /** How many seconds ago the task was made: a workflow that was started again finds it. */
  age?: number;
  /** The step that says it will never work. */
  broken?: string;
};
const cases = new Map<string, Case>();
let client: Client;
let worker: Worker;
let running: Promise<void>;
let endRuntime: () => Promise<void>;
let connections: { close(): Promise<void> }[] = [];

const of = (ref: { runId: string }) => cases.get(ref.runId)!;
const did = (ref: { runId: string }, step: string) => void of(ref).done.push({ step, at: Date.now() - of(ref).created });
const at = (c: Case, seconds: number) => new Date(c.created + seconds * 1000).toISOString();

const maybeBreak = (ref: { runId: string }, step: string) => {
  if (of(ref).broken === step) throw ApplicationFailure.nonRetryable("refused", "refused");
};

const steps = {
  startRun: async () => ({ status: "running", slaSeconds: 7200 }),
  runState: async (ref) => ({ rules_decision: "needs_human", task_status: of(ref).task }) as Awaited<ReturnType<Activities["runState"]>>,
  readInvoice: (ref, step) => (did(ref, `read ${step}`), of(ref).reading(step)),
  noteBusy: async (ref) => did(ref, "busy"),
  evaluateRules: async (ref) => (maybeBreak(ref, "evaluateRules"), { decision: "needs_human", reasons: ["auto_disabled"] }),
  hold: async () => null,
  post: async (ref) => (maybeBreak(ref, "post"), did(ref, "post"), null),
  release: async (ref) => (did(ref, "release"), null),
  createTask: async (ref, sla) => {
    const c = of(ref);
    c.created = Date.now() - (c.age ?? 0) * 1000;
    c.slaAsked = sla;
    return { taskId: randomUUID(), dueSoonAt: at(c, c.soon), dueAt: at(c, c.due), expiresAt: at(c, c.expires) };
  },
  noteDueSoon: async (ref) => did(ref, "due soon"),
  escalate: async (ref) => (maybeBreak(ref, "escalate"), did(ref, "overdue"), of(ref).task),
  expire: async (ref) => {
    did(ref, "expire");
    if (of(ref).task === "pending") of(ref).task = "expired";
    return of(ref).task;
  },
  finish: async (ref, ending) => (maybeBreak(ref, "finish"), ending),
  cleanUp: async (ref, why) => (did(ref, `clean up: ${why}`), "failed"),
} satisfies Activities;

const never = () => new Promise<Reading>(() => {});
const ok = async (): Promise<Reading> => ({ outcome: "succeeded" });

async function start(given: Partial<Case> = {}, timeScale?: number) {
  const runId = randomUUID();
  const c: Case = { soon: 600, due: 1200, expires: 3600, task: "pending", created: Date.now(), done: [], reading: ok, ...given };
  cases.set(runId, c);
  const handle = await client.workflow.start("approveInvoice", {
    workflowId: runId, taskQueue: QUEUE, args: [{ runId, orgId: randomUUID(), invoiceId: randomUUID(), ...(timeScale ? { timeScale } : {}) }],
  });
  if (c.broken !== "evaluateRules") await until("the wait to begin", async () => (await handle.fetchHistory()).events?.some((event) => event.timerStartedEventAttributes));
  const names = () => c.done.map(({ step }) => step);
  const answer = async (task: Task) => {
    c.task = task;
    await handle.signal("decision", { decisionId: randomUUID() });
  };
  return { c, handle, names, answer, when: (step: string) => c.done.find((entry) => entry.step === step)!.at };
}

beforeAll(async () => {
  endRuntime = quietRuntime(() => {});
  const temporal = await startTemporal(async (address) => {
    const connection = await Connection.connect({ address, connectTimeout: 1000 });
    connections.push(connection);
    await connection.workflowService.describeNamespace({ namespace: "default" });
    client = new Client({ connection });
    return true;
  });
  const native = await NativeConnection.connect({ address: temporal.address });
  connections = [...connections, native];
  worker = await Worker.create({
    connection: native, taskQueue: QUEUE, activities: steps, shutdownGraceTime: "1s", shutdownForceTime: "3s",
    workflowsPath: fileURLToPath(new URL("../src/workflows/approve-invoice.ts", import.meta.url)),
  });
  running = worker.run().catch(() => {}); // a reading is held open on purpose, so it is stopped by force
});

afterAll(async () => {
  worker?.shutdown();
  await running;
  await Promise.allSettled(connections.map((connection) => connection.close()));
  await endRuntime?.();
  await stopAll();
});

describe("the wait for a person", () => {
  it.concurrent("reminds, escalates and expires once each, at the times on the task, and never approves", async () => {
    const t = await start({ soon: 2, due: 4, expires: 6 });
    expect(await t.handle.result()).toBe("expired");
    expect(t.names()).toEqual(["due soon", "overdue", "expire", "release"]);
    for (const [step, seconds] of [["due soon", 2], ["overdue", 4], ["expire", 6]] as const) {
      expect(t.when(step), step).toBeGreaterThanOrEqual(seconds * 1000 - 50);
      expect(t.when(step), step).toBeLessThan(seconds * 1000 + 1900);
    }
  });

  it.concurrent("keeps the deadlines of a task that was there before, and carries out what is late at once and in order", async () => {
    const t = await start({ soon: 20, due: 40, expires: 64, age: 60 });
    expect(await t.handle.result()).toBe("expired");
    expect(t.names()).toEqual(["due soon", "overdue", "expire", "release"]);
    expect(t.when("overdue")).toBeLessThan(63_000);
    expect(t.when("expire")).toBeGreaterThanOrEqual(63_950);
    expect(t.when("expire")).toBeLessThan(67_000);
  });

  it.concurrent("takes an answer that came just before the end, not the end", async () => {
    const t = await start({ soon: 1, due: 2, expires: 4 });
    t.c.task = "approved"; // recorded, but its signal has not arrived
    expect(await t.handle.result()).toBe("approved");
    expect(t.names()).toEqual(["due soon", "overdue", "expire", "post"]);
  });

  it.concurrent("a slow reading holds up neither a deadline nor the answer", async () => {
    const t = await start({ soon: 6, due: 7, expires: 600, reading: never });
    await t.handle.signal("re_extract", { requestId: "slow" });
    await until("the escalation", () => t.names().includes("overdue"));
    await t.answer("rejected");
    expect(await t.handle.result()).toBe("rejected");
    expect(t.names()).toEqual(["read slow:1", "due soon", "overdue", "release"]);
  });

  it.concurrent("a new reading does not start the clock again", async () => {
    const t = await start({ soon: 5, due: 10, expires: 600 });
    await until("half of the time", () => t.names().includes("due soon"));
    await t.handle.signal("re_extract", { requestId: "new" });
    await until("the escalation", () => t.names().includes("overdue"));
    expect(t.names()).toEqual(["due soon", "read new:1", "overdue"]);
    // Counted again from the reading, it would come at 15 seconds.
    expect(t.when("overdue")).toBeLessThan(13_000);
    await t.answer("rejected");
    await t.handle.result();
  });

  it.concurrent.each<[string, (() => Promise<Reading>) | null]>([
    ["with nothing else going on", null],
    ["during a reading", never],
    ["between two attempts of a reading", async () => ({ outcome: "failed", code: "provider_unavailable", tryAgain: true })],
  ])("can be cancelled by hand: %s", async (_when, reading) => {
    const t = await start(reading ? { reading } : {});
    if (reading) {
      await t.handle.signal("re_extract", { requestId: "x" });
      await until("the reading", () => t.names().includes("read x:1"));
    }
    await t.handle.cancel();
    await until("the end", async () => (await t.handle.describe()).status.name === "CANCELLED");
  });

  it.concurrent("reads once for a request that arrives twice, and again for a new one", async () => {
    const t = await start();
    for (const requestId of ["one", "one", "two", "one"]) await t.handle.signal("re_extract", { requestId });
    await until("both readings", () => t.names().length >= 2);
    await t.answer("approved");
    expect(await t.handle.result()).toBe("approved");
    expect(t.names()).toEqual(["read one:1", "read two:1", "post"]);
  });

  it.concurrent("goes on when a repeated reading breaks, and reads for the next request", async () => {
    const t = await start({ reading: async (step) => {
      if (step.startsWith("bad")) throw ApplicationFailure.nonRetryable("not_active", "not_active");
      return { outcome: "succeeded" };
    } });
    await t.handle.signal("re_extract", { requestId: "bad" });
    await t.handle.signal("re_extract", { requestId: "good" });
    await until("both readings", () => t.names().length >= 2);
    await t.answer("approved");
    expect(await t.handle.result()).toBe("approved");
  });

  it.concurrent("shortens the organization's time by the time scale, and leaves it alone without one", async () => {
    const [scaled, plain] = [await start({}, 0.001), await start()];
    expect([scaled.c.slaAsked, plain.c.slaAsked]).toEqual([7, undefined]);
    for (const t of [scaled, plain]) await t.answer("rejected");
    await Promise.all([scaled.handle.result(), plain.handle.result()]);
  });
});

describe("a step that will never work", () => {
  it.concurrent.each([
    ["evaluateRules", "pending", ["clean up: internal_error"]],
    ["escalate", "pending", ["due soon", "clean up: internal_error"]],
    ["post", "approved", ["clean up: finalize_failed"]],
    ["finish", "approved", ["post", "clean up: finalize_failed"]],
    ["finish", "rejected", ["release", "clean up: internal_error"]],
  ] as [string, Task, string[]][])("%s (%s): what was done is undone, and the workflow ends", async (broken, answer, done) => {
    const t = await start({ broken, ...(broken === "escalate" ? { soon: 1, due: 2 } : {}) });
    if (answer !== "pending") await t.answer(answer);
    expect(await t.handle.result()).toBe("failed");
    expect(t.names()).toEqual(done);
  });
});
