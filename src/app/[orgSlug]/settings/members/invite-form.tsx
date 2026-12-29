"use client";

import { useActionState, useState } from "react";
import { formatDay } from "@/features/extractions/format";
import { createInvitationAction } from "@/features/invitations/actions";
import { initialCreateInvitationState } from "@/features/invitations/types";
import { ROLE_LABELS } from "@/features/organizations/roles";
import type { OrgRole } from "@/features/organizations/service";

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
            className="input"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          Role
          <select
            name="role"
            defaultValue="member"
            className="input"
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
          className="btn-primary"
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
          className="flex flex-col gap-2 rounded-lg border border-line bg-soft p-4"
        >
          <p className="font-medium">
            Invitation created for <strong>{state.email}</strong> as {ROLE_LABELS[state.role]}.
          </p>
          <p className="text-sm text-muted">
            Copy this link and send it to them yourself. It is shown only once: after you leave
            this page it cannot be shown again, and creating a new invitation for the same email
            replaces it. It expires on {formatDay(state.expiresAt.slice(0, 10))}.
          </p>
          <div className="flex gap-2">
            <input
              readOnly
              value={state.link}
              aria-label="Invitation link"
              data-testid="invitation-link"
              onFocus={(event) => event.currentTarget.select()}
              className="input min-w-0 flex-1 font-mono text-sm"
            />
            <button
              type="button"
              onClick={() => copyLink(state.link)}
              className="btn-secondary"
            >
              {copied === "copied" ? "Copied" : copied === "failed" ? "Select and copy" : "Copy link"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
