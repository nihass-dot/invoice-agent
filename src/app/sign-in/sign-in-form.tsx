"use client";

import { useActionState } from "react";
import { requestMagicLinkAction } from "@/features/auth/actions";
import { initialSignInState } from "@/features/auth/types";

export function SignInForm({
  next,
  linkProblem,
}: {
  next: string;
  linkProblem: boolean;
}) {
  const [state, formAction, pending] = useActionState(
    requestMagicLinkAction,
    initialSignInState,
  );

  if (state.status === "sent") {
    return (
      <div role="status" className="flex flex-col gap-2">
        <h2 className="text-xl font-semibold">Check your email</h2>
        <p className="text-zinc-600 dark:text-zinc-400">
          We sent a sign-in link to <strong>{state.email}</strong>. Open it on
          this device to finish signing in. It works once and expires soon.
        </p>
      </div>
    );
  }

  return (
    <form action={formAction} className="flex flex-col gap-4">
      {linkProblem && state.status === "idle" && (
        <p
          role="alert"
          className="rounded-md bg-amber-100 px-3 py-2 text-sm text-amber-900"
        >
          That sign-in link is invalid, expired, or was opened on a different
          device. Request a new one below.
        </p>
      )}

      <input type="hidden" name="next" value={next} />

      <label className="flex flex-col gap-1 text-sm font-medium">
        Email
        <input
          name="email"
          type="email"
          required
          autoComplete="email"
          className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-base text-black dark:border-zinc-700 dark:bg-zinc-900 dark:text-white"
        />
      </label>

      {state.status === "error" && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {state.message}
        </p>
      )}

      <button
        type="submit"
        disabled={pending}
        className="rounded-md bg-black px-4 py-2 font-medium text-white disabled:opacity-60 dark:bg-white dark:text-black"
      >
        {pending ? "Sending..." : "Email me a sign-in link"}
      </button>
    </form>
  );
}
