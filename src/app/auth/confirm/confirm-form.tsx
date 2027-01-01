"use client";

import Link from "next/link";
import { useActionState } from "react";
import { signInWithLinkAction } from "@/features/auth/actions";
import { initialVerifySignInState } from "@/features/auth/types";
import { SubmitButton } from "../../submit-button";

export function ConfirmForm({ tokenHash, next }: { tokenHash: string; next: string }) {
  const [state, formAction, pending] = useActionState(signInWithLinkAction, initialVerifySignInState);

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <input type="hidden" name="token_hash" value={tokenHash} />
      <input type="hidden" name="next" value={next} />

      <p className="text-muted">Press the button to finish signing in on this device.</p>

      {state.status === "error" && !pending && (
        <div className="flex flex-col gap-2 text-sm">
          <p role="alert" className="text-red-700 dark:text-red-400">
            {state.message}
          </p>
          <Link href={`/sign-in?next=${encodeURIComponent(next)}`} className="text-link">
            Ask for a new email
          </Link>
        </div>
      )}

      <SubmitButton pending={pending} waiting="Signing in..." className="btn-primary">
        Sign in
      </SubmitButton>
    </form>
  );
}
