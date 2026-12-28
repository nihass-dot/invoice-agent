"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef, useState } from "react";
import { uploadInvoiceAction } from "@/features/invoices/actions";
import { MAX_INVOICE_BYTES } from "@/features/invoices/limits";
import { initialUploadActionState, type UploadActionState } from "@/features/invoices/types";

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
  // The button is disabled while uploading, which drops keyboard focus to the page. Give it back once answered.
  const submitButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!pending && state.status !== "idle" && document.activeElement === document.body) {
      submitButton.current?.focus();
    }
  }, [state, pending]);
  const hasError = tooLarge || answer.status === "error";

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
          }}
          className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-base text-black dark:border-zinc-700 dark:bg-zinc-900 dark:text-white"
        />
      </label>
      <div>
        <button
          ref={submitButton}
          type="submit"
          disabled={pending || tooLarge}
          className="rounded-md bg-black px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-black"
        >
          {pending ? "Uploading..." : "Upload invoice"}
        </button>
      </div>

      {/* One message at a time. Errors are alerts and the success line is a status; the wrapper is not a live region
          as well, so nothing is announced twice. */}
      <div className="flex flex-col gap-1 text-sm">
        {tooLarge && (
          <p id={ERROR_ID} role="alert" className="text-red-700 dark:text-red-400" data-testid="upload-error">
            {TOO_LARGE}
          </p>
        )}
        {answer.status === "error" && (
          <p id={ERROR_ID} role="alert" className="text-red-700 dark:text-red-400" data-testid="upload-error">
            {answer.message} <span className="text-zinc-600 dark:text-zinc-400">The file was cleared from the form.</span>
          </p>
        )}
        {answer.status === "duplicate" && (
          <p role="alert" className="text-amber-800 dark:text-amber-300" data-testid="upload-duplicate">
            {answer.message}{" "}
            {answer.invoiceId && (
              <Link href={`/${orgSlug}/invoices/${answer.invoiceId}`} className="underline">
                View the existing invoice
              </Link>
            )}
          </p>
        )}
        {answer.status === "done" && (
          <p role="status" className="text-green-800 dark:text-green-400" data-testid="upload-done">
            Invoice uploaded.{" "}
            <Link href={`/${orgSlug}/invoices/${answer.invoiceId}`} className="underline">
              View it
            </Link>
          </p>
        )}
      </div>
    </form>
  );
}
