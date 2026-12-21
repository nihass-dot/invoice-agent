import type { SupabaseClient } from "@supabase/supabase-js";
import type { AuthRepo, AuthRepoError } from "./service";

/** The only place in the auth feature that talks to Supabase. */
export function createAuthRepo(supabase: { auth: SupabaseClient["auth"] }): AuthRepo {
  const toRepoError = (
    error: { status?: number; code?: string } | null,
  ): AuthRepoError => (error ? { status: error.status, code: error.code } : null);

  return {
    async getUser() {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      return user ? { id: user.id, email: user.email ?? null } : null;
    },

    async sendMagicLink(email, redirectTo) {
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: redirectTo, shouldCreateUser: true },
      });
      return toRepoError(error);
    },

    async exchangeCodeForSession(code) {
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      return toRepoError(error);
    },

    async signOut(scope) {
      const { error } = await supabase.auth.signOut({ scope });
      return toRepoError(error);
    },
  };
}
