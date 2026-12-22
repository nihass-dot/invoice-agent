import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createInvitationRepo } from "./repo";
import { listPendingInvitations } from "./service";

/**
 * Pending invitations for an organization, newest first, each flagged when it has expired.
 * Only owners and admins can read them (RLS); callers check the role first so everyone else
 * gets a clear message instead of an empty list. Not a "use server" file: Server Components only.
 */
export async function getPendingInvitations(orgId: string) {
  const supabase = await createSupabaseServerClient();
  const rows = await listPendingInvitations({ orgId }, { repo: createInvitationRepo(supabase) });
  // Read the clock after the request-time client above (Cache Components: `io()` already awaited).
  const now = Date.now();
  return rows.map((row) => ({ ...row, expired: new Date(row.expiresAt).getTime() < now }));
}
