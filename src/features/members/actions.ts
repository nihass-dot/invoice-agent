"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/features/auth/queries";
import { getActor } from "@/features/organizations/queries";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createMemberRepo } from "./repo";
import { changeMemberRole, leaveOrganization, removeMember, type MemberResult } from "./service";
import type { OrgRole } from "@/features/organizations/service";
import type { MemberActionState } from "./types";

const MESSAGES = {
  invalid_input: "That request was not valid. Reload the page and try again.",
  forbidden: "You do not have permission to do that.",
  not_found: "That person is no longer in this organization.",
  last_owner: "An organization needs at least one owner. Make someone else an owner first.",
  unavailable: "We couldn't reach the server, so nothing was changed. Please try again shortly.",
} as const;

/** Leaving has its own words: the person is talking about themselves. */
const LEAVE_MESSAGES: Record<Exclude<MemberResult, { ok: true }>["reason"], string> = {
  invalid_input: MESSAGES.invalid_input,
  forbidden: "You can't leave this organization right now. Reload the page and try again.",
  not_found: "You are no longer a member of this organization.",
  last_owner:
    "You are the only owner, and an organization needs at least one owner. Make someone else an owner before you leave.",
  unavailable: "We couldn't reach the server, so you are still a member. Please try again shortly.",
};

type ActorInfo = { slug: string; orgId: string; who: { userId: string; role: OrgRole } };

/**
 * The signed-in user and their verified role for the organization in the form, never from the client. `null` means
 * not a member (or no such organization); `"unavailable"` means the database could not be reached.
 */
async function actorFor(formData: FormData): Promise<ActorInfo | null | "unavailable"> {
  // `redirect` works by throwing, so it stays outside the try block.
  if (!(await getCurrentUser())) redirect("/sign-in");
  const orgSlug = formData.get("orgSlug");
  if (typeof orgSlug !== "string") return null;
  try {
    const actor = await getActor(orgSlug);
    if (!actor) return null;
    return {
      slug: actor.membership.org.slug,
      orgId: actor.membership.org.id,
      who: { userId: actor.user.id, role: actor.membership.role },
    };
  } catch {
    return "unavailable";
  }
}

/** A failed cache refresh must not turn a finished change into an error. */
function refresh(slug: string) {
  try {
    revalidatePath(`/${slug}/settings/members`);
  } catch {
    // The change is made; the page shows it on the next load.
  }
}

function toState(result: MemberResult, slug: string, messages: Record<string, string> = MESSAGES): MemberActionState {
  if (!result.ok) return { status: "error", message: messages[result.reason] };
  refresh(slug);
  return { status: "done" };
}

/** Runs a service call with a fresh database client. The services never throw; creating the client might. */
async function withRepo(run: (repo: ReturnType<typeof createMemberRepo>) => Promise<MemberResult>): Promise<MemberResult> {
  try {
    const supabase = await createSupabaseServerClient();
    return await run(createMemberRepo(supabase));
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

export async function changeMemberRoleAction(
  _previous: MemberActionState,
  formData: FormData,
): Promise<MemberActionState> {
  const actor = await actorFor(formData);
  if (actor === "unavailable") return { status: "error", message: MESSAGES.unavailable };
  if (!actor) return { status: "error", message: MESSAGES.forbidden };

  const result = await withRepo((repo) =>
    changeMemberRole(
      { orgId: actor.orgId, userId: formData.get("userId"), role: formData.get("role") },
      actor.who,
      { repo },
    ),
  );
  // Refused: reload the roster from the server too, so the page shows the role the person really has now (someone
  // else may have changed it), and the form puts the menu back to it.
  if (!result.ok) refresh(actor.slug);
  return toState(result, actor.slug);
}

export async function removeMemberAction(
  _previous: MemberActionState,
  formData: FormData,
): Promise<MemberActionState> {
  const actor = await actorFor(formData);
  if (actor === "unavailable") return { status: "error", message: MESSAGES.unavailable };
  if (!actor) return { status: "error", message: MESSAGES.forbidden };

  const result = await withRepo((repo) =>
    removeMember({ orgId: actor.orgId, userId: formData.get("userId") }, actor.who, { repo }),
  );
  return toState(result, actor.slug);
}

export async function leaveOrganizationAction(
  _previous: MemberActionState,
  formData: FormData,
): Promise<MemberActionState> {
  const actor = await actorFor(formData);
  if (actor === "unavailable") return { status: "error", message: LEAVE_MESSAGES.unavailable };
  // Not a member any more (or no such organization): there is nothing to leave.
  if (!actor) return { status: "error", message: LEAVE_MESSAGES.not_found };

  const result = await withRepo((repo) => leaveOrganization({ orgId: actor.orgId }, actor.who, { repo }));

  // Left: this organization's pages are no longer visible to them, so go to their other options.
  if (result.ok) redirect("/onboarding?notice=left");
  return toState(result, actor.slug, LEAVE_MESSAGES);
}
