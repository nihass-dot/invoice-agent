import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/db/database.types";
import type { InvitationRepo } from "./service";

/** The only place in the invitations feature that talks to Supabase. */
export function createInvitationRepo(supabase: SupabaseClient<Database>): InvitationRepo {
  return {
    async create({ orgId, email, role, tokenHash }) {
      const { data, error } = await supabase.rpc("create_invitation", {
        org: orgId,
        invite_email: email,
        invite_role: role,
        hash: tokenHash,
      });
      if (error) return { invitation: null, error: { message: error.message } };
      const row = data?.[0];
      if (!row) return { invitation: null, error: null };
      return {
        invitation: {
          id: row.inv_id,
          email: row.inv_email,
          role: row.inv_role,
          expiresAt: row.inv_expires_at,
        },
        error: null,
      };
    },

    async listPending(orgId) {
      // List columns explicitly: `token_hash` is not selectable, so `select('*')` would fail.
      const { data, error } = await supabase
        .from("invitations")
        .select("id, email, role, created_at, expires_at")
        .eq("org_id", orgId)
        .is("accepted_at", null)
        .is("revoked_at", null)
        .order("created_at", { ascending: false });
      if (error) throw new Error(`Could not load invitations: ${error.message}`);
      return data.map((row) => ({
        id: row.id,
        email: row.email,
        role: row.role,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
      }));
    },

    async revoke(orgId, invitationId) {
      const { data, error } = await supabase
        .from("invitations")
        .update({ revoked_at: new Date().toISOString() })
        .eq("id", invitationId)
        .eq("org_id", orgId)
        .is("accepted_at", null)
        .is("revoked_at", null)
        .select("id");
      if (error) return { revoked: false, error: { message: error.message } };
      return { revoked: data.length > 0, error: null };
    },
  };
}
