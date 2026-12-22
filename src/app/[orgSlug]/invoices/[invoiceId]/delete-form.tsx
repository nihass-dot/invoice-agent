"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { deleteInvoiceAction } from "@/features/invoices/actions";
import { initialDeleteActionState } from "@/features/invoices/types";

/**
 * Two steps, so a stray click cannot delete: first the button, then an explicit confirmation. Owners and admins only.
 * Focus moves to "Cancel" (the safe choice) when the confirmation opens and back to the button when it closes, and the
 * warning is announced to screen readers.
 */
export function DeleteForm({ orgSlug, invoiceId }: { orgSlug: string; invoiceId: string }) {
  const [state, formAction, pending] = useActionState(deleteInvoiceAction, initialDeleteActionState);
  const [confirming, setConfirming] = useState(false);
  // An error belongs to the confirmation that produced it: reopening starts clean.
  const [seen, setSeen] = useState(state);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);

  useEffect(() => {
    if (confirming) cancel.current?.focus();
    else if (wasConfirming.current) trigger.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  if (!confirming) {
    return (
      <button
        ref={trigger}
        type="button"
        onClick={() => {
          setSeen(state);
          setConfirming(true);
        }}
        className="rounded-md border border-red-700 px-4 py-2 text-sm font-medium text-red-700 dark:border-red-400 dark:text-red-400"
      >
        Delete invoice
      </button>
    );
  }

  return (
    <form action={formAction} className="flex flex-col gap-3" aria-label="Delete this invoice">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <p role="alert" className="text-sm" data-testid="delete-warning">
        This permanently deletes the invoice and its file. The same file can be uploaded again afterwards.
      </p>
      {state.status === "error" && state !== seen && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400" data-testid="delete-error">
          {state.message}
        </p>
      )}
      <div className="flex gap-3">
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-red-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {pending ? "Deleting..." : "Yes, delete it"}
        </button>
        <button ref={cancel} type="button" disabled={pending} onClick={() => setConfirming(false)} className="text-sm underline">
          Cancel
        </button>
      </div>
    </form>
  );
}
