import { cache } from "react";
import { getCurrentUser } from "@/features/auth/queries";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createOrgRepo } from "./repo";
import { findMembership, listMyOrganizations } from "./service";

/**
 * The signed-in user's membership for an organization slug, or null (not signed in, not a member,
 * or no such organization). Deduplicated per request, so the layout guard and the page share one
 * query. Not a "use server" file: it is only for Server Components.
 */
export const getMembershipForSlug = cache(async (slug: string) => {
  const user = await getCurrentUser();
  if (!user) return null;
  const supabase = await createSupabaseServerClient();
  return findMembership({ slug, userId: user.id }, { repo: createOrgRepo(supabase) });
});

/**
 * The membership of a user the caller has ALREADY verified (for example a route handler that called
 * `getCurrentUser`), so the auth server is asked once per request. React's `cache` does not deduplicate in route
 * handlers, so `getMembershipForSlug` there would ask again.
 */
export async function getMembershipForUser(slug: string, userId: string) {
  const supabase = await createSupabaseServerClient();
  return findMembership({ slug, userId }, { repo: createOrgRepo(supabase) });
}

/** Every organization the signed-in user belongs to, sorted by name. Empty when signed out. */
export const getMyOrganizations = cache(async () => {
  const user = await getCurrentUser();
  if (!user) return [];
  const supabase = await createSupabaseServerClient();
  return listMyOrganizations({ userId: user.id }, { repo: createOrgRepo(supabase) });
});

/** The signed-in user and their verified membership for an organization slug, or null. */
export async function getActor(slug: string) {
  const user = await getCurrentUser();
  if (!user) return null;
  const membership = await getMembershipForSlug(slug);
  if (!membership) return null;
  return { user, membership };
}
