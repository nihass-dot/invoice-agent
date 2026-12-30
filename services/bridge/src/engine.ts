/** What a workflow is told: ids only. Everything else is read from the database again (spec 004). */
export type WorkflowInput = { runId: string; orgId: string; invoiceId: string };

export type Signal =
  | { name: "decision"; decisionId: string }
  /** `requestId` is the outbox row's id: the same request delivered twice carries the same one. */
  | { name: "re_extract"; requestId: string };

/** The workflow engine as the relay sees it. Task T5 implements it with Temporal; tests use a fake. Both may throw. */
export interface Engine {
  /** Starting a workflow id that was started before must answer `already_started`, not start it again. */
  start(workflowId: string, input: WorkflowInput): Promise<"started" | "already_started">;
  signal(workflowId: string, signal: Signal): Promise<"delivered" | "no_workflow">;
}
