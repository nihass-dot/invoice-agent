"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef, useState } from "react";
import { uploadInvoiceAction } from "@/features/invoices/actions";
import { MAX_INVOICE_BYTES } from "@/features/invoices/limits";
import { initialUploadActionState, type UploadActionState } from "@/features/invoices/types";
import { SubmitButton } from "../../submit-button";

const TOO_LARGE = "That file is larger than 4 MB. Choose a smaller PDF, PNG or JPEG.";

/**
 * A request body over the server's limit is rejected before the action runs, which makes the call itself fail.
 * Show the same plain message instead of an error page.
 */
async function safeUpload(previous: UploadActionState, formData: FormData): Promise<UploadActionState> {
  try {
    return await uploadInvoiceAction(previous, formData);
  } catch {
    return {
      status: "error",
      message:
        "The upload did not complete, so it may not have been saved. Check the invoice list before trying again. If the file is over 4 MB, choose a smaller one.",
    };
  }
}

const ERROR_ID = "upload-file-error";

export function UploadForm({ orgSlug }: { orgSlug: string }) {
  const [state, formAction, pending] = useActionState(safeUpload, initialUploadActionState);
  const [tooLarge, setTooLarge] = useState(false);
  const [choices, setChoices] = useState(0);
  // A new file was chosen since the last answer: the old answer (an error, or "Invoice uploaded") is about another
  // file, so it is hidden until the next answer.
  const [answerIsStale, setAnswerIsStale] = useState(false);
  // React resets the form after every answer, so the file input is empty again: the size check and the stale flag
  // must reset with it, or the button could stay disabled for a file that is no longer chosen.
  const [seen, setSeen] = useState(state);
  if (seen !== state) {
    setSeen(state);
    setTooLarge(false);
    setAnswerIsStale(false);
  }
  const answer = tooLarge || answerIsStale ? initialUploadActionState : state;
  // Spec 008: one key per attempt, made at its first submit, so a repeated submission gets the same answer. It is
  // cleared once the answer arrives, so the next attempt gets a new key. (A hidden input keeps its value through the
  // form reset, hence the explicit clear.)
  const keyInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (keyInput.current) keyInput.current.value = "";
  }, [state]);
  const hasError = tooLarge || (answer.status === "error" && !pending);

  return (
    <form
      action={formAction}
      onSubmit={() => {
        if (keyInput.current && !keyInput.current.value) keyInput.current.value = crypto.randomUUID();
      }}
      className="flex flex-col gap-3"
      aria-label="Upload an invoice"
    >
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="idempotencyKey" defaultValue="" ref={keyInput} data-testid="upload-key" />
      <label className="flex flex-col gap-1 text-sm font-medium">
        Invoice file (PDF, PNG or JPEG, up to 4 MB)
        <input
          name="file"
          type="file"
          required
          accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
          aria-invalid={hasError || undefined}
          aria-describedby={hasError ? ERROR_ID : undefined}
          // Friendly early check. The server checks again; this only saves sending a file that cannot be accepted.
          onChange={(event) => {
            setTooLarge((event.target.files?.[0]?.size ?? 0) > MAX_INVOICE_BYTES);
            setAnswerIsStale(true);
            setChoices((count) => count + 1);
          }}
          className="dropzone"
        />
      </label>
      <div>
        <SubmitButton pending={pending} waiting="Uploading..." disabled={tooLarge} className="btn-primary">
          Upload invoice
        </SubmitButton>
      </div>

      {/* One message at a time. Errors are alerts. The success line sits in a status that is always there, so a screen
          reader hears it change. The wrapper is not a live region as well, so nothing is announced twice. */}
      <div className="flex flex-col gap-1 text-sm">
        {tooLarge && (
          // A new element for each chosen file, so a second large file is announced too.
          <p key={choices} id={ERROR_ID} role="alert" className="text-red-700 dark:text-red-400" data-testid="upload-error">
            {TOO_LARGE}
          </p>
        )}
        {answer.status === "error" && !pending && (
          <p id={ERROR_ID} role="alert" className="text-red-700 dark:text-red-400" data-testid="upload-error">
            {answer.message} <span className="text-muted">The file was cleared from the form.</span>
          </p>
        )}
        {answer.status === "duplicate" && !pending && (
          <p role="alert" className="text-amber-800 dark:text-amber-300" data-testid="upload-duplicate">
            {answer.message}{" "}
            {answer.invoiceId && (
              <Link href={`/${orgSlug}/invoices/${answer.invoiceId}`} className="text-link">
                View the existing invoice
              </Link>
            )}
          </p>
        )}
        <div role="status">
        {answer.status === "done" && !pending && (
          <p className="text-green-800 dark:text-green-400" data-testid="upload-done">
            Invoice uploaded.{" "}
            <Link href={`/${orgSlug}/invoices/${answer.invoiceId}`} className="text-link">
              View it
            </Link>
          </p>
        )}
        </div>
      </div>
    </form>
  );
}
