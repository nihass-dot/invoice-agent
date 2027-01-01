"use client";

import { startTransition, useActionState, useEffect, useRef } from "react";
import { saveSettingsAction } from "@/features/approvals/actions";
import { SETTINGS_MESSAGES } from "@/features/approvals/messages";
import type { SettingsField } from "@/features/approvals/schema";
import { initialSettingsState, type SettingsActionState } from "@/features/approvals/types";

/** A lost connection makes the call itself fail: say so and keep what was typed. */
async function safeSave(previous: SettingsActionState, formData: FormData): Promise<SettingsActionState> {
  try {
    return await saveSettingsAction(previous, formData);
  } catch {
    return { status: "error", message: SETTINGS_MESSAGES.unavailable, fields: {} };
  }
}

type Values = { enabled: boolean; maxAmount: string; dailyMaxAmount: string; currency: string; minConfidence: number; slaHours: number };

const FIELDS: { name: SettingsField; label: string; hint: string; inputMode: "decimal" | "numeric" | "text" }[] = [
  { name: "maxAmount", label: "Approve automatically up to", hint: "In the currency below, such as 500.00. With 0, a person decides on every invoice.", inputMode: "decimal" },
  { name: "dailyMaxAmount", label: "Most to approve automatically in a day", hint: "The total of all invoices in one day (UTC), in the same currency. Above it, a person decides. With 0, nothing is approved automatically.", inputMode: "decimal" },
  { name: "currency", label: "Currency", hint: "Three letters, such as USD. An invoice in another currency goes to a person.", inputMode: "text" },
  { name: "minConfidence", label: "Lowest confidence (%)", hint: "From 50 to 100. When the reader was less sure than this, a person decides.", inputMode: "numeric" },
  { name: "slaHours", label: "Hours to decide", hint: "From 1 to 168. After this time, a waiting invoice is overdue.", inputMode: "numeric" },
];

export function SettingsForm({ orgSlug, ...values }: { orgSlug: string } & Values) {
  const [state, formAction, pending] = useActionState(safeSave, initialSettingsState);
  const form = useRef<HTMLFormElement>(null);
  const errors = state.status === "error" ? state.fields : {};

  useEffect(() => {
    if (state.status === "error") form.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
  }, [state]);

  return (
    <form
      ref={form}
      action={formAction}
      // Sent by hand, because a form with an action is cleared after every answer and what was typed would be lost.
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        if (!pending) startTransition(() => formAction(data));
      }}
      className="card copies mr-3.5 flex flex-col gap-5"
      aria-label="Approval settings"
      aria-busy={pending}
    >
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <label className="flex items-start gap-3 text-sm">
        <input type="checkbox" name="enabled" defaultChecked={values.enabled} className="mt-0.5 size-4 accent-approve" />
        <span>
          <span className="font-medium">Approve simple invoices automatically</span>
          <span className="block text-muted">Only when every rule below is met. Otherwise a person decides.</span>
        </span>
      </label>
      {FIELDS.map(({ name, label, hint, inputMode }) => (
        <div key={name} className="flex flex-col gap-1 text-sm">
          <label htmlFor={name} className="font-medium">
            {label}
          </label>
          <input
            id={name}
            name={name}
            defaultValue={values[name]}
            inputMode={inputMode}
            autoComplete="off"
            required
            aria-invalid={errors[name] !== undefined}
            aria-describedby={errors[name] ? `${name}-hint ${name}-error` : `${name}-hint`}
            className="input max-w-48"
          />
          <p id={`${name}-hint`} className="text-muted">
            {hint}
          </p>
          {errors[name] && (
            <p id={`${name}-error`} className="text-red-700 dark:text-red-400">
              {errors[name]}
            </p>
          )}
        </div>
      ))}
      <p className="text-sm text-muted">Changes count for invoices that start after you save.</p>
      <button type="submit" aria-disabled={pending} className="btn-primary self-start">
        Save settings
      </button>
      <p role="status" className={`text-sm ${state.status === "error" && !pending ? "text-red-700 dark:text-red-400" : ""}`} data-testid="settings-result">
        {pending ? "Saving." : state.status === "done" ? "Settings saved." : state.status === "error" ? state.message : ""}
      </p>
    </form>
  );
}
