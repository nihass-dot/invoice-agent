import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/db/database.types";
import type { MemberRepo } from "./service";

/** The only place in the members feature that talks to Supabase. */
export function createMemberRepo(supabase: SupabaseClient<Database>): MemberRepo {
  return {
    async list(orgId) {
      const { data, error } = await supabase.rpc("list_members", { org: orgId });
      if (error) throw new Error(`Could not load members: ${error.message}`);
      return data.map((row) => ({
        userId: row.member_id,
        // The generated type says string, but an account without an email address gives null here.
        email: (row.member_email as string | null) || null,
        role: row.member_role,
        joinedAt: row.joined_at,
      }));
    },

    async findRole(orgId, userId) {
      const { data, error } = await supabase
        .from("memberships")
        .select("role")
        .eq("org_id", orgId)
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw new Error(`Could not load member: ${error.message}`);
      return data?.role ?? null;
    },

    async changeRole(orgId, userId, role) {
      const { data, error } = await supabase
        .from("memberships")
        .update({ role })
        .eq("org_id", orgId)
        .eq("user_id", userId)
        .select("user_id");
      if (error) return { changed: false, error: { message: error.message } };
      return { changed: data.length > 0, error: null };
    },

    async remove(orgId, userId) {
      const { data, error } = await supabase
        .from("memberships")
        .delete()
        .eq("org_id", orgId)
        .eq("user_id", userId)
        .select("user_id");
      if (error) return { removed: false, error: { message: error.message } };
      return { removed: data.length > 0, error: null };
    },
  };
}
