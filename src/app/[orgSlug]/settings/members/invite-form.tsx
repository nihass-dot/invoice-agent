"use client";

import { useActionState, useState } from "react";
import { formatDay } from "@/features/extractions/format";
import { createInvitationAction } from "@/features/invitations/actions";
import { initialCreateInvitationState } from "@/features/invitations/types";
import { ROLE_LABELS } from "@/features/organizations/roles";
import type { OrgRole } from "@/features/organizations/service";
import { SubmitButton } from "../../../submit-button";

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
  // About one link: the next invitation starts as not copied.
  const [copy, setCopy] = useState<{ link: string; worked: boolean } | null>(null);
  const copied = state.status === "created" && copy?.link === state.link ? copy : null;

  async function copyLink(link: string) {
    setCopy(null); // So that a second copy is said again.
    try {
      await navigator.clipboard.writeText(link);
      setCopy({ link, worked: true });
    } catch {
      setCopy({ link, worked: false }); // The link is also in a selectable field below.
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
        <SubmitButton pending={pending} waiting="Creating..." className="btn-primary">
          Create invitation
        </SubmitButton>
      </form>

      {state.status === "error" && !pending && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {state.message}
        </p>
      )}

      <div className={state.status === "created" ? "flex flex-col gap-2 rounded-lg border border-line bg-soft p-4" : "sr-only"}>
        {/* Always rendered, so a screen reader hears it change. Only the sentence: the long link is a field of its own. */}
        <p role="status" className="font-medium" data-testid="invite-result">
          {state.status === "created" && (
            <span key={state.link}>
              Invitation created for <strong>{state.email}</strong> as {ROLE_LABELS[state.role]}.
            </span>
          )}
        </p>
        {state.status === "created" && (
          <>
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
              {copied ? (copied.worked ? "Copied" : "Select and copy") : "Copy link"}
            </button>
          </div>
          </>
        )}
        <p role="status" className="sr-only" data-testid="copy-result">
          {copied && (copied.worked ? "Link copied." : "The link could not be copied. Select it in the field and copy it.")}
        </p>
      </div>
    </div>
  );
}
