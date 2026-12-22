import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createMemberRepo } from "./repo";
import { listMembers } from "./service";

/** The roster of an organization (members only, enforced by `list_members`). Server Components only. */
export async function getMembers(orgId: string) {
  const supabase = await createSupabaseServerClient();
  return listMembers({ orgId }, { repo: createMemberRepo(supabase) });
}
