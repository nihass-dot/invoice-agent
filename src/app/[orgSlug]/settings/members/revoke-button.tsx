"use client";

import { useActionState } from "react";
import { revokeInvitationAction } from "@/features/invitations/actions";
import { initialRevokeInvitationState } from "@/features/invitations/types";

export function RevokeButton({
  orgSlug,
  invitationId,
  email,
}: {
  orgSlug: string;
  invitationId: string;
  email: string;
}) {
  const [state, formAction, pending] = useActionState(
    revokeInvitationAction,
    initialRevokeInvitationState,
  );

  return (
    <form action={formAction} className="flex items-center gap-2">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="invitationId" value={invitationId} />
      <button
        type="submit"
        disabled={pending}
        aria-label={`Revoke invitation for ${email}`}
        className="text-sm text-red-700 underline disabled:opacity-60 dark:text-red-400"
      >
        {pending ? "Revoking..." : "Revoke"}
      </button>
      {state.status === "error" && (
        <span role="alert" className="text-sm text-red-700 dark:text-red-400">
          {state.message}
        </span>
      )}
    </form>
  );
}
