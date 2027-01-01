"use client";

import { useActionState } from "react";
import { createOrganizationAction } from "@/features/organizations/actions";
import { initialCreateOrgState } from "@/features/organizations/types";
import { SubmitButton } from "../submit-button";

export function CreateOrgForm() {
  const [state, formAction, pending] = useActionState(
    createOrganizationAction,
    initialCreateOrgState,
  );

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <label className="flex flex-col gap-1 text-sm font-medium">
        Organization name
        <input
          name="name"
          type="text"
          required
          minLength={2}
          maxLength={60}
          autoComplete="organization"
          className="input"
        />
      </label>

      {state.status === "error" && !pending && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {state.message}
        </p>
      )}

      <SubmitButton pending={pending} waiting="Creating..." className="btn-primary">
        Create organization
      </SubmitButton>
    </form>
  );
}
