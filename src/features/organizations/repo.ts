import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/db/database.types";
import type { OrgRepo } from "./service";

/** The only place in the organizations feature that talks to Supabase. */
export function createOrgRepo(supabase: SupabaseClient<Database>): OrgRepo {
  return {
    async createOrganization(name) {
      const { data, error } = await supabase.rpc("create_organization", { org_name: name });
      if (error) return { org: null, error: { message: error.message } };
      return { org: { id: data.id, name: data.name, slug: data.slug }, error: null };
    },

    async findMembership(slug, userId) {
      // Filter on the caller's own row: RLS lets members read every membership of their
      // organizations, so without `user_id` this could return somebody else's role.
      const { data, error } = await supabase
        .from("memberships")
        .select("role, organizations!inner(id, name, slug)")
        .eq("user_id", userId)
        .eq("organizations.slug", slug)
        .maybeSingle();

      if (error) throw new Error(`Could not load membership: ${error.message}`);
      if (!data) return null;
      const { organizations: org, role } = data;
      return { org: { id: org.id, name: org.name, slug: org.slug }, role };
    },

    async listForUser(userId) {
      // Filter on the caller's own rows: RLS lets members read every membership of their
      // organizations, so without `user_id` this would list colleagues' memberships too.
      const { data, error } = await supabase
        .from("memberships")
        .select("role, organizations!inner(id, name, slug)")
        .eq("user_id", userId);
      if (error) throw new Error(`Could not load organizations: ${error.message}`);
      return data.map(({ organizations: org, role }) => ({
        org: { id: org.id, name: org.name, slug: org.slug },
        role,
      }));
    },
  };
}
