"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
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

export function UploadForm({ orgSlug }: { orgSlug: string }) {
  const [state, formAction, pending] = useActionState(safeUpload, initialUploadActionState);
  const [tooLarge, setTooLarge] = useState(false);

  return (
    <form action={formAction} className="flex flex-col gap-3" aria-label="Upload an invoice">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <label className="flex flex-col gap-1 text-sm font-medium">
        Invoice file (PDF, PNG or JPEG, up to 4 MB)
        <input
          name="file"
          type="file"
          required
          accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
          // Friendly early check. The server checks again; this only saves sending a file that cannot be accepted.
          onChange={(event) => setTooLarge((event.target.files?.[0]?.size ?? 0) > MAX_INVOICE_BYTES)}
          className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-base text-black dark:border-zinc-700 dark:bg-zinc-900 dark:text-white"
        />
      </label>
      <div>
        <button
          type="submit"
          disabled={pending || tooLarge}
          className="rounded-md bg-black px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-black"
        >
          {pending ? "Uploading..." : "Upload invoice"}
        </button>
      </div>

      <div aria-live="polite" className="flex flex-col gap-1 text-sm">
        {tooLarge && (
          <p role="alert" className="text-red-700 dark:text-red-400" data-testid="upload-error">
            {TOO_LARGE}
          </p>
        )}
        {!tooLarge && state.status === "error" && (
          <p role="alert" className="text-red-700 dark:text-red-400" data-testid="upload-error">
            {state.message}
          </p>
        )}
        {!tooLarge && state.status === "duplicate" && (
          <p role="alert" className="text-amber-800 dark:text-amber-300" data-testid="upload-duplicate">
            {state.message}{" "}
            {state.invoiceId && (
              <Link href={`/${orgSlug}/invoices/${state.invoiceId}`} className="underline">
                View the existing invoice
              </Link>
            )}
          </p>
        )}
        {!tooLarge && state.status === "done" && (
          <p className="text-green-800 dark:text-green-400" data-testid="upload-done">
            Invoice uploaded.{" "}
            <Link href={`/${orgSlug}/invoices/${state.invoiceId}`} className="underline">
              View it
            </Link>
          </p>
        )}
      </div>
    </form>
  );
}
