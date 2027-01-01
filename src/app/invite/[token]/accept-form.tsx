"use client";

import { useActionState } from "react";
import { acceptInvitationAction } from "@/features/invitations/actions";
import { initialAcceptInvitationState } from "@/features/invitations/types";
import { SubmitButton } from "../../submit-button";

export function AcceptForm({ token }: { token: string }) {
  const [state, formAction, pending] = useActionState(
    acceptInvitationAction,
    initialAcceptInvitationState,
  );

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name="token" value={token} />
      {state.status === "error" && !pending && (
        <p role="alert" className="rounded-md bg-amber-100 px-3 py-2 text-sm text-amber-900">
          {state.message}
        </p>
      )}
      <SubmitButton pending={pending} waiting="Joining..." className="btn-primary">
        Accept invitation
      </SubmitButton>
    </form>
  );
}
