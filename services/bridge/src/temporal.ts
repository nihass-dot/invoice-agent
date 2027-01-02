// The workflow engine, as the relay sees it (engine.ts), made with Temporal.
import { fileURLToPath } from "node:url";
import { type Client, WorkflowExecutionAlreadyStartedError, WorkflowNotFoundError } from "@temporalio/client";
import type { Engine } from "./engine.ts";

export const TASK_QUEUE = "approvals";
export const WORKFLOW = "approveInvoice";
export const WORKFLOWS_PATH = fileURLToPath(new URL("./workflows/approve-invoice.ts", import.meta.url));

const ENDED = new Set(["COMPLETED", "FAILED", "CANCELLED", "TERMINATED", "TIMED_OUT"]);

export function createEngine(client: Client, timeScale = 1): Engine {
  return {
    async start(workflowId, input) {
      try {
        await client.workflow.start(WORKFLOW, {
          workflowId,
          taskQueue: TASK_QUEUE,
          args: [timeScale === 1 ? input : { ...input, timeScale }],
          // Delivered twice is started once, also when the first one has already ended.
          workflowIdReusePolicy: "REJECT_DUPLICATE",
          workflowIdConflictPolicy: "FAIL",
        });
        return "started";
      } catch (error) {
        if (error instanceof WorkflowExecutionAlreadyStartedError) return "already_started";
        throw error;
      }
    },
    async signal(workflowId, { name, ...ids }) {
      try {
        await client.workflow.getHandle(workflowId).signal(name, ids);
        return "delivered";
      } catch (error) {
        if (error instanceof WorkflowNotFoundError) return "no_workflow";
        throw error;
      }
    },
    async look(workflowId) {
      try {
        const { status } = await client.workflow.getHandle(workflowId).describe();
        // Anything else (paused, or a word this version does not know) is left alone.
        return ENDED.has(status.name) ? "ended" : "running";
      } catch (error) {
        if (error instanceof WorkflowNotFoundError) return "missing";
        throw error;
      }
    },
    async ping() {
      await client.workflowService.describeNamespace({ namespace: client.options.namespace });
    },
  };
}
