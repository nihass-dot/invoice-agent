"use client";

import { startTransition, useActionState, useEffect, useRef } from "react";
import { correctAction } from "@/features/approvals/actions";
import { CORRECTION_MESSAGES } from "@/features/approvals/messages";
import type { CorrectionField } from "@/features/approvals/schema";
import { initialCorrectionState, type CorrectionActionState } from "@/features/approvals/types";
import { SubmitButton } from "../../../submit-button";

/** A lost connection makes the call itself fail, perhaps after the correction was saved: say so and keep what was typed. */
async function safeCorrect(previous: CorrectionActionState, formData: FormData): Promise<CorrectionActionState> {
  try {
    return await correctAction(previous, formData);
  } catch {
    return { status: "error", message: CORRECTION_MESSAGES.unavailable, fields: {} };
  }
}

const FIELDS: { name: CorrectionField; label: string; hint?: string; type?: "date"; inputMode?: "decimal" }[] = [
  { name: "vendorName", label: "Vendor" },
  { name: "invoiceNumber", label: "Invoice number" },
  { name: "invoiceDate", label: "Invoice date", type: "date" },
  { name: "dueDate", label: "Due date", type: "date" },
  { name: "currency", label: "Currency", hint: "Three letters, such as USD." },
  { name: "total", label: "Total", hint: "With tax, such as 1250.50.", inputMode: "decimal" },
  { name: "tax", label: "Tax", inputMode: "decimal" },
];

/**
 * Corrects the details of a waiting invoice. The result line stays when the form goes (`open` false: decided meanwhile),
 * and is outside the <details>, so it can always be read and take the focus.
 */
export function CorrectionForm({
  orgSlug,
  taskId,
  extractionId,
  values,
  amountsNeedCurrency,
  open,
}: {
  orgSlug: string;
  taskId: string;
  /** The values on this page. The correction is refused if there are newer ones by now. */
  extractionId: string | null;
  values: Record<CorrectionField, string>;
  /** An amount was read without a currency, so its field starts empty. */
  amountsNeedCurrency: boolean;
  open: boolean;
}) {
  const [state, formAction, pending] = useActionState(safeCorrect, initialCorrectionState);
  const form = useRef<HTMLFormElement>(null);
  const result = useRef<HTMLParagraphElement>(null);
  const errors = state.status === "error" ? state.fields : {};

  useEffect(() => {
    if (state.status === "idle") return;
    const wrong = form.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]');
    (wrong ?? result.current)?.focus();
  }, [state]);

  return (
    <>
      {open && (
        <details className="text-sm" data-testid="correction">
          <summary className="min-h-6 cursor-pointer font-medium">Correct these details</summary>
          <form
            // New values on the page start the form again from them.
            key={extractionId}
            ref={form}
            action={formAction}
            // Sent by hand, because a form with an action is cleared after every answer and what was typed would be lost.
            onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              if (!pending) startTransition(() => formAction(data));
            }}
            className="mt-3 flex flex-col gap-4"
            aria-label="Correct the details"
            aria-busy={pending}
          >
            <input type="hidden" name="orgSlug" value={orgSlug} />
            <input type="hidden" name="taskId" value={taskId} />
            <input type="hidden" name="extractionId" value={extractionId ?? ""} />
            <p className="text-muted">
              Enter what the original says. Leave a field empty if the invoice does not say. Your email address is shown with the
              correction, and what was read is kept.
            </p>
            {amountsNeedCurrency && (
              <p id="correct-amounts-note">
                The amounts were read without a currency. Enter the currency, and the total and tax again.
              </p>
            )}
            {FIELDS.map(({ name, label, hint, type = "text", inputMode }) => {
              const id = `correct-${name}`;
              const error = errors[name];
              const unread = amountsNeedCurrency && (name === "currency" || name === "total" || name === "tax");
              const notes = [unread && "correct-amounts-note", hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ");
              return (
                <div key={name} className="flex flex-col gap-1">
                  <label htmlFor={id} className="font-medium">
                    {label}
                  </label>
                  <input
                    id={id}
                    name={name}
                    type={type}
                    defaultValue={values[name]}
                    inputMode={inputMode}
                    autoComplete="off"
                    aria-invalid={error !== undefined}
                    aria-describedby={notes || undefined}
                    className={`input ${name === "vendorName" || name === "invoiceNumber" ? "" : "max-w-48"}`}
                  />
                  {hint && (
                    <p id={`${id}-hint`} className="text-muted">
                      {hint}
                    </p>
                  )}
                  {error && (
                    <p id={`${id}-error`} className="text-danger">
                      {error}
                    </p>
                  )}
                </div>
              );
            })}
            <SubmitButton pending={pending} waiting="Saving" className="btn-secondary self-start">
              Save correction
            </SubmitButton>
          </form>
        </details>
      )}
      {/* Always rendered, so a screen reader hears changes to it. */}
      <p
        ref={result}
        role="status"
        tabIndex={-1}
        className={`text-sm ${state.status === "error" && !pending ? "text-danger" : ""}`}
        data-testid="correction-result"
      >
        {pending ? "Saving your correction." : state.status === "done" ? CORRECTION_MESSAGES.done : state.status === "error" ? state.message : ""}
      </p>
    </>
  );
}
