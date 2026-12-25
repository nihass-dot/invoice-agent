"use client";

import { useActionState, useEffect, useRef } from "react";
import { runExtractionAction } from "@/features/extractions/actions";
import { NEEDS_REVIEW_MESSAGE } from "@/features/extractions/messages";
import { initialExtractActionState } from "@/features/extractions/types";

/**
 * The "Read this invoice" button. Its label stays the same while a run is going so a screen reader hears the progress
 * once, from the status line. The run is one request of up to 45 seconds (spec 003 rule 12), so the button says it
 * is working and the result is announced to screen readers. The reading itself appears in the history below, which the
 * action refreshes.
 */
export function ExtractionForm({ orgSlug, invoiceId, hasRuns }: { orgSlug: string; invoiceId: string; hasRuns: boolean }) {
  const [state, formAction, pending] = useActionState(runExtractionAction, initialExtractActionState);
  // Spec 008: one key per attempt, made at its first submit and cleared when the answer arrives.
  const keyInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (keyInput.current) keyInput.current.value = "";
  }, [state]);

  return (
    <form
      action={formAction}
      onSubmit={() => {
        if (keyInput.current && !keyInput.current.value) keyInput.current.value = crypto.randomUUID();
      }}
      className="flex flex-col gap-3"
      aria-label="Read this invoice"
      aria-busy={pending}
    >
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="idempotencyKey" defaultValue="" ref={keyInput} data-testid="extract-key" />
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <div>
        <button
          type="submit"
          // aria-disabled, not disabled: a disabled button drops keyboard focus to the page body mid-run. Clicks are
          // ignored while a run is going instead.
          aria-disabled={pending}
          onClick={(event) => {
            if (pending) event.preventDefault();
          }}
          data-testid="extract-button"
          className="rounded-md bg-black px-4 py-2 text-sm font-medium text-white aria-disabled:opacity-50 dark:bg-white dark:text-black"
        >
          {hasRuns ? "Read again" : "Read this invoice"}
        </button>
      </div>
      {/* Always rendered, so a screen reader hears changes to it. */}
      <p role="status" className="text-sm" data-testid="extract-status">
        {pending
          ? "Reading the invoice. This can take up to 45 seconds."
          : state.status === "done"
            ? state.outcome === "needs_review"
              ? NEEDS_REVIEW_MESSAGE
              : "The invoice was read. The result is below."
            : ""}
      </p>
      {state.status === "error" && !pending && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400" data-testid="extract-error">
          {state.message}
        </p>
      )}
    </form>
  );
}
