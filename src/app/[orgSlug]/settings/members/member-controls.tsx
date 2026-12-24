"use client";

import { useActionState, useState } from "react";
import {
  changeMemberRoleAction,
  leaveOrganizationAction,
  removeMemberAction,
} from "@/features/members/actions";
import { initialMemberActionState } from "@/features/members/types";
import type { OrgRole } from "@/features/organizations/service";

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
  const [state, formAction, pending] = useActionState(changeMemberRoleAction, initialMemberActionState);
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
        className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm text-black dark:border-zinc-700 dark:bg-zinc-900 dark:text-white"
      >
        {options.map((role) => (
          <option key={role} value={role}>
            {role}
          </option>
        ))}
      </select>
      <button
        type="submit"
        disabled={pending}
        aria-label={`Save role for ${email}`}
        className="rounded-md border border-zinc-300 px-2 py-1 text-sm disabled:opacity-60 dark:border-zinc-700"
      >
        {pending ? "Saving..." : "Save"}
      </button>
      {state.status === "error" && <ErrorText message={state.message} />}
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
  const [state, formAction, pending] = useActionState(removeMemberAction, initialMemberActionState);

  return (
    <form action={formAction} className="flex items-center gap-2">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="userId" value={userId} />
      <button
        type="submit"
        disabled={pending}
        aria-label={`Remove ${email}`}
        className="text-sm text-red-700 underline disabled:opacity-60 dark:text-red-400"
      >
        {pending ? "Removing..." : "Remove"}
      </button>
      {state.status === "error" && <ErrorText message={state.message} />}
    </form>
  );
}

export function LeaveButton({ orgSlug }: { orgSlug: string }) {
  const [state, formAction, pending] = useActionState(leaveOrganizationAction, initialMemberActionState);

  return (
    <form action={formAction} className="flex items-center gap-2">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <button
        type="submit"
        disabled={pending}
        className="text-sm text-red-700 underline disabled:opacity-60 dark:text-red-400"
      >
        {pending ? "Leaving..." : "Leave organization"}
      </button>
      {state.status === "error" && <ErrorText message={state.message} />}
    </form>
  );
}
