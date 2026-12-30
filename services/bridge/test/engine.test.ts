import { bundleWorkflowCode } from "@temporalio/worker";
import { WorkflowExecutionAlreadyStartedError, WorkflowNotFoundError, type Client } from "@temporalio/client";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { StepError } from "../src/errors.ts";
import { createEngine } from "../src/temporal.ts";
import { forHistory } from "../src/worker.ts";
import { INVOICE, ORG, RUN, uuid } from "./helpers.ts";

const input = { runId: RUN, orgId: ORG, invoiceId: INVOICE };

function clientWith(error?: Error) {
  const act = async () => {
    if (error) throw error;
  };
  const start = vi.fn(act);
  const signal = vi.fn(act);
  const getHandle = vi.fn(() => ({ signal }));
  return { client: { workflow: { start, getHandle } } as unknown as Client, start, signal, getHandle };
}

describe("the engine", () => {
  it("starts a workflow by its id, once and for ever", async () => {
    const t = clientWith();
    expect(await createEngine(t.client).start("w", input)).toBe("started");
    expect(t.start).toHaveBeenCalledWith("approveInvoice", {
      workflowId: "w", taskQueue: "approvals", args: [input], workflowIdReusePolicy: "REJECT_DUPLICATE", workflowIdConflictPolicy: "FAIL",
    });
    const again = clientWith(new WorkflowExecutionAlreadyStartedError("x", "w", "approveInvoice"));
    expect(await createEngine(again.client).start("w", input)).toBe("already_started");
  });

  it("passes a signal on with its ids only", async () => {
    const t = clientWith();
    expect(await createEngine(t.client).signal("w", { name: "decision", decisionId: uuid(9) })).toBe("delivered");
    expect(t.getHandle).toHaveBeenCalledWith("w");
    expect(t.signal).toHaveBeenCalledWith("decision", { decisionId: uuid(9) });
    const gone = clientWith(new WorkflowNotFoundError("x", "w", undefined));
    expect(await createEngine(gone.client).signal("w", { name: "decision", decisionId: uuid(9) })).toBe("no_workflow");
  });

  it("does not call an outage an answer", async () => {
    const down = createEngine(clientWith(new Error("14 UNAVAILABLE")).client);
    await expect(down.start("w", input)).rejects.toThrow();
    await expect(down.signal("w", { name: "decision", decisionId: uuid(9) })).rejects.toThrow();
  });
});

describe("what the engine's history gets to see of an error", () => {
  it("is the fixed word, and whether to try again", () => {
    expect(forHistory(new StepError("unavailable", true))).toMatchObject({ message: "unavailable", type: "unavailable", nonRetryable: false, stack: "" });
    expect(forHistory(new StepError("not_active", false))).toMatchObject({ type: "not_active", nonRetryable: true });
  });

  it("is nothing at all of an error nobody expected", () => {
    const failure = forHistory(new TypeError("cannot read Acme Ltd, 5000 USD"));
    expect(failure).toMatchObject({ message: "internal_error", nonRetryable: true, stack: "" });
    expect(JSON.stringify([failure, failure.message, failure.cause ?? null])).not.toContain("Acme");
  });
});

it("the workflow uses nothing its sandbox forbids", async () => {
  const quiet = { trace() {}, debug() {}, info() {}, warn() {}, error() {}, log() {} };
  const { code } = await bundleWorkflowCode({ workflowsPath: fileURLToPath(new URL("../src/workflows/approve-invoice.ts", import.meta.url)), logger: quiet });
  expect(code).not.toContain("supabase-js");
}, 30_000);
