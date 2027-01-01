"use client";

import { useActionState } from "react";
import { requestMagicLinkAction } from "@/features/auth/actions";
import { initialSignInState } from "@/features/auth/types";
import { Notice } from "../arrival";
import { SubmitButton } from "../submit-button";
import { CodeForm } from "./code-form";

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
      <div className="flex flex-col gap-5">
        <Notice className="flex flex-col gap-2">
          <h2 className="text-xl font-semibold">Check your email</h2>
          <p className="text-muted">
            We sent a code and a link to <strong>{state.email}</strong>. Type the
            code here, or open the link. They work once and expire soon.
          </p>
        </Notice>
        <CodeForm email={state.email} next={next} />
        {/* A full page load on purpose: it brings back the empty email form. */}
        <a href={`/sign-in?next=${encodeURIComponent(next)}`} className="text-link text-sm">
          Use another address or send a new email
        </a>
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
          className="input"
        />
      </label>

      {state.status === "error" && !pending && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {state.message}
        </p>
      )}

      <SubmitButton pending={pending} waiting="Sending..." className="btn-primary">
        Email me a sign-in link
      </SubmitButton>
    </form>
  );
}
