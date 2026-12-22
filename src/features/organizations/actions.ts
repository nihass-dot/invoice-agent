"use server";

import { redirect } from "next/navigation";
import { getCurrentUser } from "@/features/auth/queries";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createOrgRepo } from "./repo";
import { createOrganization } from "./service";
import type { CreateOrgState } from "./types";

const MESSAGES = {
  invalid_name: "Enter a name between 2 and 60 characters.",
  limit_reached: "You have reached the limit of 10 organizations you can create.",
  unavailable: "We couldn't create the organization. Please try again shortly.",
} as const;

export async function createOrganizationAction(
  _previous: CreateOrgState,
  formData: FormData,
): Promise<CreateOrgState> {
  // Authorization is checked here AND enforced by the RPC (it requires auth.uid()).
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in?next=%2Fonboarding");

  const supabase = await createSupabaseServerClient();
  const result = await createOrganization(
    { name: formData.get("name") },
    { repo: createOrgRepo(supabase) },
  );

  if (!result.ok) {
    if (result.reason === "not_authenticated") redirect("/sign-in?next=%2Fonboarding");
    return { status: "error", message: MESSAGES[result.reason] };
  }

  // redirect() must be called outside try/catch; the slug comes from the database.
  redirect(`/${result.org.slug}`);
}
