"use client";

import { useActionState, useEffect, useRef } from "react";
import { reopenAction } from "@/features/approvals/actions";
import { REOPEN_MESSAGES } from "@/features/approvals/messages";
import { initialReopenState, type ReopenState } from "@/features/approvals/types";

/** A lost connection makes the call itself fail, perhaps after it was saved: say so and keep the page. */
async function safeReopen(previous: ReopenState, formData: FormData): Promise<ReopenState> {
  try {
    return await reopenAction(previous, formData);
  } catch {
    return { status: "error", message: REOPEN_MESSAGES.unavailable };
  }
}

/** Opens a finished invoice for one more decision (spec 004 rule 13). `open` is false once it cannot be offered. */
export function ReopenForm({ orgSlug, invoiceId, open }: { orgSlug: string; invoiceId: string; open: boolean }) {
  const [state, formAction, pending] = useActionState(safeReopen, initialReopenState);
  const result = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!open && state.status !== "idle") result.current?.focus();
  }, [open, state]);

  return (
    <div className="flex flex-col gap-2">
      {open && (
        <form action={formAction} className="flex flex-col gap-3" aria-label="Open this invoice again" aria-busy={pending}>
          <input type="hidden" name="orgSlug" value={orgSlug} />
          <input type="hidden" name="invoiceId" value={invoiceId} />
          <label className="flex flex-col gap-1 text-sm">
            Why should it be decided again?
            <textarea name="reason" required maxLength={500} rows={2} className="input" />
          </label>
          <div>
            {/* aria-disabled, not disabled: a disabled button drops keyboard focus to the page body. */}
            <button
              type="submit"
              aria-disabled={pending}
              onClick={(event) => {
                if (pending) event.preventDefault();
              }}
              className="btn-secondary"
            >
              Open again
            </button>
          </div>
        </form>
      )}
      {/* Always rendered, so a screen reader hears changes to it. */}
      <p
        ref={result}
        role="status"
        tabIndex={-1}
        className={`text-sm ${state.status === "error" && !pending ? "text-red-700 dark:text-red-400" : ""}`}
        data-testid="reopen-result"
      >
        {pending ? "Opening it again." : state.status === "error" ? state.message : state.status === "done" ? REOPEN_MESSAGES.done : ""}
      </p>
    </div>
  );
}
