"use client";

import { useActionState } from "react";
import { acceptInvitationAction } from "@/features/invitations/actions";
import { initialAcceptInvitationState } from "@/features/invitations/types";

export function AcceptForm({ token }: { token: string }) {
  const [state, formAction, pending] = useActionState(
    acceptInvitationAction,
    initialAcceptInvitationState,
  );

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name="token" value={token} />
      {state.status === "error" && (
        <p role="alert" className="rounded-md bg-amber-100 px-3 py-2 text-sm text-amber-900">
          {state.message}
        </p>
      )}
      <button
        type="submit"
        disabled={pending}
        className="rounded-md bg-black px-4 py-2 font-medium text-white disabled:opacity-60 dark:bg-white dark:text-black"
      >
        {pending ? "Joining..." : "Accept invitation"}
      </button>
    </form>
  );
}
