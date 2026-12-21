"use client";

import { useActionState } from "react";
import { createOrganizationAction } from "@/features/organizations/actions";
import { initialCreateOrgState } from "@/features/organizations/types";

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
          className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-base text-black dark:border-zinc-700 dark:bg-zinc-900 dark:text-white"
        />
      </label>

      {state.status === "error" && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {state.message}
        </p>
      )}

      <button
        type="submit"
        disabled={pending}
        className="rounded-md bg-black px-4 py-2 font-medium text-white disabled:opacity-60 dark:bg-white dark:text-black"
      >
        {pending ? "Creating..." : "Create organization"}
      </button>
    </form>
  );
}
