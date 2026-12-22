"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/features/auth/queries";
import { getActor } from "@/features/organizations/queries";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createMemberRepo } from "./repo";
import { changeMemberRole, leaveOrganization, removeMember, type MemberResult } from "./service";
import type { MemberActionState } from "./types";

const MESSAGES = {
  invalid_input: "That request was not valid. Reload the page and try again.",
  forbidden: "You do not have permission to do that.",
  not_found: "That person is no longer in this organization.",
  last_owner: "An organization needs at least one owner. Make someone else an owner first.",
  unavailable: "Something went wrong. Please try again shortly.",
} as const;

/** The signed-in user and their verified role for the organization in the form, never from the client. */
async function actorFor(formData: FormData) {
  if (!(await getCurrentUser())) redirect("/sign-in");
  const orgSlug = formData.get("orgSlug");
  if (typeof orgSlug !== "string") return null;
  const actor = await getActor(orgSlug);
  if (!actor) return null;
  return {
    slug: actor.membership.org.slug,
    orgId: actor.membership.org.id,
    who: { userId: actor.user.id, role: actor.membership.role },
  };
}

function toState(result: MemberResult, slug: string): MemberActionState {
  if (!result.ok) return { status: "error", message: MESSAGES[result.reason] };
  revalidatePath(`/${slug}/settings/members`);
  return { status: "done" };
}

export async function changeMemberRoleAction(
  _previous: MemberActionState,
  formData: FormData,
): Promise<MemberActionState> {
  const actor = await actorFor(formData);
  if (!actor) return { status: "error", message: MESSAGES.forbidden };

  const supabase = await createSupabaseServerClient();
  const result = await changeMemberRole(
    { orgId: actor.orgId, userId: formData.get("userId"), role: formData.get("role") },
    actor.who,
    { repo: createMemberRepo(supabase) },
  );
  return toState(result, actor.slug);
}

export async function removeMemberAction(
  _previous: MemberActionState,
  formData: FormData,
): Promise<MemberActionState> {
  const actor = await actorFor(formData);
  if (!actor) return { status: "error", message: MESSAGES.forbidden };

  const supabase = await createSupabaseServerClient();
  const result = await removeMember(
    { orgId: actor.orgId, userId: formData.get("userId") },
    actor.who,
    { repo: createMemberRepo(supabase) },
  );
  return toState(result, actor.slug);
}

export async function leaveOrganizationAction(
  _previous: MemberActionState,
  formData: FormData,
): Promise<MemberActionState> {
  const actor = await actorFor(formData);
  if (!actor) return { status: "error", message: MESSAGES.forbidden };

  const supabase = await createSupabaseServerClient();
  const result = await leaveOrganization({ orgId: actor.orgId }, actor.who, {
    repo: createMemberRepo(supabase),
  });

  // Left: this organization's pages are no longer visible to them, so go to their other options.
  if (result.ok) redirect("/onboarding");
  return toState(result, actor.slug);
}
