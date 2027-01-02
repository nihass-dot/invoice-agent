// Runs the workflow and its steps, and the relay, the reconciler and the reminders beside them, until it is told to stop.
import { ApplicationFailure } from "@temporalio/activity";
import { Client, Connection } from "@temporalio/client";
import { DefaultLogger, makeTelemetryFilterString, NativeConnection, Runtime, Worker } from "@temporalio/worker";
import { createActivities, type Activities } from "./activities.ts";
import { createAgentClient } from "./agent.ts";
import type { Config } from "./config.ts";
import { createDb } from "./db.ts";
import { StepError } from "./errors.ts";
import { createHeartbeat } from "./heartbeat.ts";
import { createBrevoMailer } from "./mail.ts";
import { createPing } from "./ping.ts";
import { runReconciler } from "./reconcile.ts";
import { runRelay } from "./relay.ts";
import { runReminders } from "./reminders.ts";
import { createEngine, TASK_QUEUE, WORKFLOWS_PATH } from "./temporal.ts";

/** An error's text and stack are kept in the engine's history, so only the fixed word goes there. */
export function forHistory(error: unknown): ApplicationFailure {
  const { code, retryable } = error instanceof StepError ? error : { code: "internal_error", retryable: false };
  const failure = ApplicationFailure.create({ message: code, type: code, nonRetryable: !retryable });
  failure.stack = "";
  return failure;
}

function guarded(activities: Activities): Activities {
  return Object.fromEntries(
    Object.entries(activities).map(([name, step]) => [
      name,
      async (...args: unknown[]) => {
        try {
          return await (step as (...args: unknown[]) => Promise<unknown>)(...args);
        } catch (error) {
          throw forHistory(error);
        }
      },
    ]),
  ) as Activities;
}

/**
 * Once per process, before anything else of the SDK is used. When the SDK has an error to report, only that fact is said.
 * What it returns must be called at the end, or the SDK keeps the process alive.
 */
export function quietRuntime(report: (words: string) => void): () => Promise<void> {
  const runtime = Runtime.install({
    shutdownSignals: [], // main.ts decides when to stop, the relay included
    logger: new DefaultLogger("ERROR", () => report("the workflow engine's client reported an error")),
    telemetryOptions: { logging: { filter: makeTelemetryFilterString({ core: "ERROR", other: "ERROR" }), forward: {} } },
  });
  return () => runtime.shutdown();
}

/** Calls `ready` when it can take work, and `report` with fixed words when something beside the workflow stops working. Resolves when `signal` was aborted and the work in hand is done. Rejects when it cannot start. An engine that goes away later is waited for. */
export async function runBridge(config: Config, signal: AbortSignal, ready: () => void, report: (words: string) => void = () => {}): Promise<void> {
  const { address, namespace } = config.temporal;
  // Otherwise the SDK would put this computer's name into the history.
  const identity = "bridge";
  const beat = config.heartbeatDir ? createHeartbeat(config.heartbeatDir) : undefined;
  beat?.("alive"); // from here on, a start that hangs is noticed too
  const connection = await Connection.connect({ address });
  try {
    const native = await NativeConnection.connect({ address });
    try {
      const db = createDb(config.supabase);
      const activities = createActivities({ db, agent: createAgentClient(config.agent) });
      const worker = await Worker.create({
        connection: native,
        namespace,
        identity,
        taskQueue: TASK_QUEUE,
        ...(config.workflowBundle ? { workflowBundle: { codePath: config.workflowBundle } } : { workflowsPath: WORKFLOWS_PATH }),
        activities: guarded(activities),
        shutdownGraceTime: "10s",
      });
      ready();
      // Whichever ends first takes the other with it.
      const stop = new AbortController();
      const stopping = AbortSignal.any([signal, stop.signal]);
      const engine = createEngine(new Client({ connection, namespace, identity }), config.timeScale);
      const ping = config.pingUrl ? createPing(config.pingUrl) : undefined;
      const healthy = () => {
        beat?.("ready");
        ping?.();
      };
      const beside = Promise.all([
        runRelay({ db, engine, pollMs: config.pollMs, signal: stopping, alive: () => beat?.("alive"), healthy }),
        runReconciler({ db, engine, cleanUp: activities.cleanUp, everyMs: config.reconcileMs, signal: stopping }),
        config.mail && runReminders({ db, mailer: createBrevoMailer(config.mail), appUrl: config.mail.appUrl, dailyCap: config.mail.dailyCap, report, signal: stopping }),
      ]);
      try {
        await worker.runUntil(beside);
      } finally {
        stop.abort();
        await beside;
      }
    } finally {
      await native.close();
    }
  } finally {
    await connection.close();
  }
}
