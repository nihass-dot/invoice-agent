import { cache } from "react";
import { getCurrentUser } from "@/features/auth/queries";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createOrgRepo } from "./repo";
import { findMembership } from "./service";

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
