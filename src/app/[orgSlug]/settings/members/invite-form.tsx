"use client";

import { useActionState, useState } from "react";
import { createInvitationAction } from "@/features/invitations/actions";
import { initialCreateInvitationState } from "@/features/invitations/types";
import type { OrgRole } from "@/features/organizations/service";

const ROLE_LABELS: Record<OrgRole, string> = {
  owner: "Owner",
  admin: "Admin",
  approver: "Approver",
  member: "Member",
};

export function InviteForm({
  orgSlug,
  roles,
}: {
  orgSlug: string;
  /** Roles the signed-in user may invite (owners only appear for owners). */
  roles: OrgRole[];
}) {
  const [state, formAction, pending] = useActionState(
    createInvitationAction,
    initialCreateInvitationState,
  );
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");

  async function copyLink(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setCopied("copied");
    } catch {
      setCopied("failed"); // The link is also in a selectable field below.
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <form action={formAction} className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <input type="hidden" name="orgSlug" value={orgSlug} />
        <label className="flex flex-1 flex-col gap-1 text-sm font-medium">
          Email
          <input
            name="email"
            type="email"
            required
            autoComplete="off"
            className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-base text-black dark:border-zinc-700 dark:bg-zinc-900 dark:text-white"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          Role
          <select
            name="role"
            defaultValue="member"
            className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-base text-black dark:border-zinc-700 dark:bg-zinc-900 dark:text-white"
          >
            {roles.map((role) => (
              <option key={role} value={role}>
                {ROLE_LABELS[role]}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-black px-4 py-2 font-medium text-white disabled:opacity-60 dark:bg-white dark:text-black"
        >
          {pending ? "Creating..." : "Create invitation"}
        </button>
      </form>

      {state.status === "error" && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {state.message}
        </p>
      )}

      {state.status === "created" && (
        <div
          role="status"
          className="flex flex-col gap-2 rounded-md border border-zinc-300 p-4 dark:border-zinc-700"
        >
          <p className="font-medium">
            Invitation created for <strong>{state.email}</strong> as {ROLE_LABELS[state.role]}.
          </p>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Copy this link and send it to them yourself. It is shown only once: after you leave
            this page it cannot be shown again, and creating a new invitation for the same email
            replaces it. It expires on {state.expiresAt.slice(0, 10)}.
          </p>
          <div className="flex gap-2">
            <input
              readOnly
              value={state.link}
              aria-label="Invitation link"
              data-testid="invitation-link"
              onFocus={(event) => event.currentTarget.select()}
              className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-zinc-50 px-3 py-2 font-mono text-sm dark:border-zinc-700 dark:bg-zinc-900"
            />
            <button
              type="button"
              onClick={() => copyLink(state.link)}
              className="rounded-md border border-zinc-300 px-3 py-2 text-sm font-medium dark:border-zinc-700"
            >
              {copied === "copied" ? "Copied" : copied === "failed" ? "Select and copy" : "Copy link"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
