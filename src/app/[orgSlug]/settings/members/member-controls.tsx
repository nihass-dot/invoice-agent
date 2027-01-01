"use client";

import { useActionState, useState } from "react";
import {
  changeMemberRoleAction,
  leaveOrganizationAction,
  removeMemberAction,
} from "@/features/members/actions";
import { initialMemberActionState, type MemberActionState } from "@/features/members/types";
import { ROLE_LABELS } from "@/features/organizations/roles";
import type { OrgRole } from "@/features/organizations/service";
import { SubmitButton } from "../../../submit-button";
import { useAnnounce } from "./announcer";

/** Runs the action and says `done()` when it worked. Not in an effect: a removed person's row is gone by then. */
function useSaying(
  action: (previous: MemberActionState, formData: FormData) => Promise<MemberActionState>,
  done: (formData: FormData) => string,
) {
  const announce = useAnnounce();
  return async (previous: MemberActionState, formData: FormData) => {
    const answer = await action(previous, formData);
    if (answer.status === "done") announce(done(formData));
    return answer;
  };
}

function ErrorText({ message }: { message: string }) {
  return (
    <span role="alert" className="text-sm text-red-700 dark:text-red-400">
      {message}
    </span>
  );
}

export function RoleForm({
  orgSlug,
  userId,
  email,
  current,
  options,
}: {
  orgSlug: string;
  userId: string;
  email: string;
  current: OrgRole;
  /** Roles the signed-in user may set for this person (always includes the current role). */
  options: OrgRole[];
}) {
  const [state, formAction, pending] = useActionState(
    useSaying(changeMemberRoleAction, (formData) => `${email} now has the role ${ROLE_LABELS[formData.get("role") as OrgRole]}.`),
    initialMemberActionState,
  );
  // The menu must never keep showing a choice the server refused. It starts from `current` (the server's role, which
  // the action reloads, also after a refusal) and is rebuilt from it after every refusal. React also resets the form
  // after each submission, which goes back to the same `defaultValue`. Not a controlled select: a form reset would
  // move a controlled select to its first option.
  const [refusals, setRefusals] = useState(0);
  const [seen, setSeen] = useState(state);
  if (seen !== state) {
    setSeen(state);
    if (state.status === "error") setRefusals((count) => count + 1);
  }

  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="userId" value={userId} />
      <select
        key={`${current}-${refusals}`}
        name="role"
        defaultValue={current}
        aria-label={`Role for ${email}`}
        className="input py-1 text-sm"
      >
        {options.map((role) => (
          <option key={role} value={role}>
            {ROLE_LABELS[role]}
          </option>
        ))}
      </select>
      <SubmitButton pending={pending} waiting="Saving..." aria-label={`Save role for ${email}`} className="btn-secondary py-1">
        Save
      </SubmitButton>
      {state.status === "error" && !pending && <ErrorText message={state.message} />}
    </form>
  );
}

export function RemoveButton({
  orgSlug,
  userId,
  email,
}: {
  orgSlug: string;
  userId: string;
  email: string;
}) {
  const [state, formAction, pending] = useActionState(
    useSaying(removeMemberAction, () => `${email} was removed from the organization.`),
    initialMemberActionState,
  );

  return (
    <form action={formAction} className="flex items-center gap-2">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="userId" value={userId} />
      <SubmitButton pending={pending} waiting="Removing..." aria-label={`Remove ${email}`} className="text-sm text-red-700 underline aria-disabled:opacity-60 dark:text-red-400">
        Remove
      </SubmitButton>
      {state.status === "error" && !pending && <ErrorText message={state.message} />}
    </form>
  );
}

export function LeaveButton({ orgSlug }: { orgSlug: string }) {
  const [state, formAction, pending] = useActionState(leaveOrganizationAction, initialMemberActionState);

  return (
    <form action={formAction} className="flex items-center gap-2">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <SubmitButton pending={pending} waiting="Leaving..." className="text-sm text-red-700 underline aria-disabled:opacity-60 dark:text-red-400">
        Leave organization
      </SubmitButton>
      {state.status === "error" && !pending && <ErrorText message={state.message} />}
    </form>
  );
}
