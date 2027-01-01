"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/features/auth/queries";
import { getMembershipForSlug } from "@/features/organizations/queries";
import { getEnv } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createInvitationRepo } from "./repo";
import { acceptInvitation, createInvitation, revokeInvitation } from "./service";
import { acceptInvitationSchema } from "./schema";
import type { AcceptInvitationState, CreateInvitationState, RevokeInvitationState } from "./types";

const CREATE_MESSAGES = {
  invalid_input: "Enter a valid email address and choose a role.",
  forbidden: "You do not have permission to invite people with that role.",
  already_member: "That person is already a member of this organization.",
  limit: "Your organization has created 50 invitations today. Try again tomorrow.",
  unavailable: "We couldn't create the invitation. Please try again shortly.",
} as const;

const REVOKE_MESSAGES = {
  forbidden: "You do not have permission to revoke invitations.",
  not_found: "That invitation is no longer pending.",
  unavailable: "We couldn't revoke the invitation. Please try again shortly.",
} as const;

/** Verified user and role for the organization named in the form, or a redirect/null. */
async function actorFor(orgSlug: FormDataEntryValue | null) {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  if (typeof orgSlug !== "string") return null;
  // The organization id and the caller's role come from the database, never from the form.
  return getMembershipForSlug(orgSlug);
}

export async function createInvitationAction(
  _previous: CreateInvitationState,
  formData: FormData,
): Promise<CreateInvitationState> {
  const membership = await actorFor(formData.get("orgSlug"));
  if (!membership) return { status: "error", message: CREATE_MESSAGES.forbidden };

  const supabase = await createSupabaseServerClient();
  const result = await createInvitation(
    { orgId: membership.org.id, email: formData.get("email"), role: formData.get("role") },
    membership.role,
    { repo: createInvitationRepo(supabase), appUrl: getEnv().NEXT_PUBLIC_APP_URL },
  );

  if (!result.ok) {
    if (result.reason === "not_authenticated") redirect("/sign-in");
    return { status: "error", message: CREATE_MESSAGES[result.reason] };
  }

  revalidatePath(`/${membership.org.slug}/settings/members`);
  // The link is returned to the caller once and kept only in that browser's form state.
  return {
    status: "created",
    link: result.link,
    email: result.invitation.email,
    role: result.invitation.role,
    expiresAt: result.invitation.expiresAt,
  };
}

export async function revokeInvitationAction(
  _previous: RevokeInvitationState,
  formData: FormData,
): Promise<RevokeInvitationState> {
  const membership = await actorFor(formData.get("orgSlug"));
  if (!membership) return { status: "error", message: REVOKE_MESSAGES.forbidden };

  const supabase = await createSupabaseServerClient();
  const result = await revokeInvitation(
    { orgId: membership.org.id, invitationId: formData.get("invitationId") },
    membership.role,
    { repo: createInvitationRepo(supabase) },
  );

  if (!result.ok) return { status: "error", message: REVOKE_MESSAGES[result.reason] };

  revalidatePath(`/${membership.org.slug}/settings/members`);
  return { status: "revoked" };
}

const ACCEPT_MESSAGES = {
  invalid_link: "This invitation link is not valid. Ask the person who invited you for a new one.",
  not_found: "This invitation link is not valid. Ask the person who invited you for a new one.",
  used: "This invitation has already been used.",
  revoked: "This invitation was cancelled. Ask the person who invited you for a new one.",
  expired: "This invitation has expired. Ask the person who invited you for a new one.",
  unavailable: "We couldn't accept the invitation. Please try again shortly.",
} as const;

/** Joins the organization. Runs only on a button press (POST), never when the page loads. */
export async function acceptInvitationAction(
  _previous: AcceptInvitationState,
  formData: FormData,
): Promise<AcceptInvitationState> {
  const token = formData.get("token");
  const validToken = acceptInvitationSchema.safeParse({ token });
  const signInPath = validToken.success
    ? `/sign-in?next=${encodeURIComponent(`/invite/${validToken.data.token}`)}`
    : "/sign-in";

  const user = await getCurrentUser();
  if (!user) redirect(signInPath);

  const supabase = await createSupabaseServerClient();
  const result = await acceptInvitation({ token }, { repo: createInvitationRepo(supabase) });

  if (result.ok) redirect(`/${result.orgSlug}`);

  switch (result.reason) {
    case "already_member":
      // Already in this organization: take them there instead of showing an error.
      if (result.orgSlug) redirect(`/${result.orgSlug}`);
      return { status: "error", message: "You are already a member of this organization." };
    case "not_authenticated":
      redirect(signInPath);
    case "wrong_email":
      return {
        status: "error",
        message: result.domain
          ? `This invitation was sent to an email address at ${result.domain}. Sign out and sign in with that address to accept it.`
          : "This invitation was sent to a different email address. Sign out and sign in with the address it was sent to.",
      };
    default:
      return { status: "error", message: ACCEPT_MESSAGES[result.reason] };
  }
}
