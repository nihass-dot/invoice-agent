"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { deleteInvoiceAction } from "@/features/invoices/actions";
import { initialDeleteActionState } from "@/features/invoices/types";
import { SubmitButton } from "../../../submit-button";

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
        className="btn-danger-outline self-start"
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
      {state.status === "error" && state !== seen && !pending && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400" data-testid="delete-error">
          {state.message}
        </p>
      )}
      <div className="flex gap-3">
        <SubmitButton pending={pending} waiting="Deleting..." className="btn-danger">
          Yes, delete it
        </SubmitButton>
        <button ref={cancel} type="button" aria-disabled={pending || undefined} onClick={() => !pending && setConfirming(false)} className="text-sm underline">
          Cancel
        </button>
      </div>
    </form>
  );
}
