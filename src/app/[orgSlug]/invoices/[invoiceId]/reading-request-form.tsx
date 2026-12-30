"use client";

import { useActionState, useEffect, useRef } from "react";
import { requestReadingAction } from "@/features/approvals/actions";
import { READING_REQUEST_MESSAGES } from "@/features/approvals/messages";
import { initialReadingRequestState, type ReadingRequestState } from "@/features/approvals/types";

/** A lost connection makes the call itself fail, perhaps after the request was saved: say so and keep the page. */
async function safeRequest(previous: ReadingRequestState, formData: FormData): Promise<ReadingRequestState> {
  try {
    return await requestReadingAction(previous, formData);
  } catch {
    return { status: "error", message: READING_REQUEST_MESSAGES.unavailable };
  }
}

/**
 * Asks the workflow to read a waiting invoice again (spec 004 rule 14). It stays on the page when nobody is waited for
 * any more (`open` false), so a refusal for that reason can still be read, and focus moves to it with the button gone.
 */
export function ReadingRequestForm({ orgSlug, invoiceId, open }: { orgSlug: string; invoiceId: string; open: boolean }) {
  const [state, formAction, pending] = useActionState(safeRequest, initialReadingRequestState);
  const result = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!open && state.status !== "idle") result.current?.focus();
  }, [open, state]);

  return (
    <>
      {open && (
        <form action={formAction} className="flex flex-col gap-3" aria-label="Ask for another reading" aria-busy={pending}>
          <input type="hidden" name="orgSlug" value={orgSlug} />
          <input type="hidden" name="invoiceId" value={invoiceId} />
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
              Ask for another reading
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
        data-testid="reading-request-result"
      >
        {pending ? "Asking for another reading." : state.status === "idle" ? "" : state.message}
      </p>
    </>
  );
}
