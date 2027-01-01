"use client";

import { useActionState } from "react";
import { signInWithCodeAction } from "@/features/auth/actions";
import { initialVerifySignInState } from "@/features/auth/types";
import { SubmitButton } from "../submit-button";

/** Types the code from the sign-in email. It works when the link does not, for example with the mail on another device. */
export function CodeForm({ email, next }: { email: string; next: string }) {
  const [state, formAction, pending] = useActionState(signInWithCodeAction, initialVerifySignInState);
  const failed = state.status === "error" && !pending;

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <input type="hidden" name="email" value={email} />
      <input type="hidden" name="next" value={next} />

      <label className="flex flex-col gap-1 text-sm font-medium">
        Code from the email
        <input
          name="code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          required
          pattern="[0-9\s]{6,20}"
          title="The digits from the email"
          aria-invalid={failed || undefined}
          aria-describedby={failed ? "code-error" : undefined}
          className="input"
        />
      </label>

      {failed && (
        <p id="code-error" role="alert" className="text-sm text-red-700 dark:text-red-400">
          {state.message}
        </p>
      )}

      <SubmitButton pending={pending} waiting="Checking..." className="btn-primary">
        Sign in
      </SubmitButton>
    </form>
  );
}
