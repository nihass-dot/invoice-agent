"use client";

import { useActionState } from "react";
import { revokeInvitationAction } from "@/features/invitations/actions";
import { initialRevokeInvitationState, type RevokeInvitationState } from "@/features/invitations/types";
import { SubmitButton } from "../../../submit-button";
import { useAnnounce } from "./announcer";

export function RevokeButton({
  orgSlug,
  invitationId,
  email,
}: {
  orgSlug: string;
  invitationId: string;
  email: string;
}) {
  const announce = useAnnounce();
  // Said from here and not from an effect: this row is gone once the new list arrives.
  async function revoke(previous: RevokeInvitationState, formData: FormData) {
    const answer = await revokeInvitationAction(previous, formData);
    if (answer.status === "revoked") announce(`The invitation for ${email} was revoked.`);
    return answer;
  }
  const [state, formAction, pending] = useActionState(
    revoke,
    initialRevokeInvitationState,
  );

  return (
    <form action={formAction} className="flex items-center gap-2">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="invitationId" value={invitationId} />
      <SubmitButton pending={pending} waiting="Revoking..." aria-label={`Revoke invitation for ${email}`} className="text-sm text-red-700 underline aria-disabled:opacity-60 dark:text-red-400">
        Revoke
      </SubmitButton>
      {state.status === "error" && !pending && (
        <span role="alert" className="text-sm text-red-700 dark:text-red-400">
          {state.message}
        </span>
      )}
    </form>
  );
}
