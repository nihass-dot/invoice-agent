"use client";

import { startTransition, useActionState, useEffect, useRef } from "react";
import { decideAction } from "@/features/approvals/actions";
import { DECISION_MESSAGES } from "@/features/approvals/messages";
import { initialDecisionState, type DecisionActionState } from "@/features/approvals/types";

/** A lost connection makes the call itself fail, perhaps after the decision was saved: say so and keep the page. */
async function safeDecide(previous: DecisionActionState, formData: FormData): Promise<DecisionActionState> {
  try {
    return await decideAction(previous, formData);
  } catch {
    return { status: "error", message: DECISION_MESSAGES.unavailable };
  }
}

/**
 * Approve and Reject, with one reason box. It stays on the page once the invoice is decided (`open` false), so the
 * result is still announced after the buttons are gone, and keyboard focus moves to that result.
 */
export function DecisionForm({
  orgSlug,
  taskId,
  extractionId,
  open,
  blocked,
}: {
  orgSlug: string;
  taskId: string;
  /** The reading on this page. The decision is refused if there is a newer one by now. */
  extractionId: string | null;
  open: boolean;
  /** Why this person can only reject, in plain words. */
  blocked: string | null;
}) {
  const [state, formAction, pending] = useActionState(safeDecide, initialDecisionState);
  const reason = useRef<HTMLTextAreaElement>(null);
  const result = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (state.status === "error" && state.field === "reason") reason.current?.focus();
    else if (state.status !== "idle") result.current?.focus();
  }, [state]);

  const reasonError = state.status === "error" && state.field === "reason" && !pending;
  const ignoreWhilePending = (event: React.MouseEvent) => {
    if (pending) event.preventDefault();
  };

  return (
    <>
      {open && (
        <form
          action={formAction}
          // Sent by hand, because a form with an action is cleared after every answer and the typed reason would be lost.
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
            startTransition(() => formAction(data));
          }}
          className="flex flex-col gap-3"
          aria-label="Decide on this invoice"
          aria-busy={pending}
        >
          <input type="hidden" name="orgSlug" value={orgSlug} />
          <input type="hidden" name="taskId" value={taskId} />
          <input type="hidden" name="extractionId" value={extractionId ?? ""} />
          {blocked && (
            <p className="text-sm" data-testid="approve-blocked">
              {blocked}
            </p>
          )}
          <label className="flex flex-col gap-1 text-sm font-medium">
            {blocked ? "Reason" : "Reason (needed to reject)"}
            <textarea
              ref={reason}
              name="reason"
              rows={3}
              className="input"
              aria-invalid={reasonError}
              aria-describedby={reasonError ? "decision-result" : undefined}
            />
          </label>
          {/* aria-disabled, not disabled: a disabled button drops keyboard focus to the page body. */}
          <div className="flex flex-wrap gap-3">
            {!blocked && (
              <button type="submit" name="decision" value="approved" aria-disabled={pending} onClick={ignoreWhilePending} className="btn-primary">
                Approve
              </button>
            )}
            <button type="submit" name="decision" value="rejected" aria-disabled={pending} onClick={ignoreWhilePending} className="btn-danger-outline">
              Reject
            </button>
          </div>
        </form>
      )}
      {/* Always rendered, so a screen reader hears changes to it. */}
      <p
        id="decision-result"
        ref={result}
        role="status"
        tabIndex={-1}
        className={`text-sm ${state.status === "error" && !pending ? "text-red-700 dark:text-red-400" : ""}`}
        data-testid="decision-result"
      >
        {pending
          ? "Saving your decision."
          : state.status === "done"
            ? `You ${state.decision} this invoice.`
            : state.status === "error"
              ? state.message
              : ""}
      </p>
    </>
  );
}
