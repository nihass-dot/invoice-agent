/** What a workflow is told: ids only. Everything else is read from the database again (spec 004). */
export type WorkflowInput = {
  runId: string;
  orgId: string;
  invoiceId: string;
  /** Makes every wait shorter in tests and demos. Absent means 1. */
  timeScale?: number;
};

export type Signal =
  | { name: "decision"; decisionId: string }
  /** `requestId` is the outbox row's id: the same request delivered twice carries the same one. */
  | { name: "re_extract"; requestId: string };

/** The workflow engine as the relay sees it. `temporal.ts` implements it; the relay's tests use a fake. Both may throw. */
export interface Engine {
  /** Starting a workflow id that was started before must answer `already_started`, not start it again. */
  start(workflowId: string, input: WorkflowInput): Promise<"started" | "already_started">;
  signal(workflowId: string, signal: Signal): Promise<"delivered" | "no_workflow">;
  /** `missing`: the engine does not know this id. `ended`: it does, and nothing more will happen. */
  look(workflowId: string): Promise<"running" | "ended" | "missing">;
  /** Whether the engine is there at all. Throws when it is not. */
  ping(): Promise<void>;
}
