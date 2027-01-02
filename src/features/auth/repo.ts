import type { SupabaseClient } from "@supabase/supabase-js";
import type { AuthRepo, AuthRepoError } from "./service";

const isOutage = (error: { status?: number; name?: string }) =>
  error.name === "AuthRetryableFetchError" || (error.status ?? 0) >= 500;

/** The only place in the auth feature that talks to Supabase. */
export function createAuthRepo(supabase: { auth: SupabaseClient["auth"] }): AuthRepo {
  const toRepoError = (
    error: { status?: number; code?: string } | null,
  ): AuthRepoError => (error ? { status: error.status, code: error.code } : null);

  return {
    async getUser() {
      const {
        data: { user },
        error,
      } = await supabase.auth.getUser();
      // "Cannot reach the sign-in service" must show an error, not send the person to sign in again.
      if (error && isOutage(error)) throw new Error("auth_unavailable");
      return user ? { id: user.id, email: user.email ?? null } : null;
    },

    async sendMagicLink(email, redirectTo) {
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: redirectTo, shouldCreateUser: true },
      });
      return toRepoError(error);
    },

    async verifyEmailCode(email, code) {
      const { error } = await supabase.auth.verifyOtp({ email, token: code, type: "email" });
      return toRepoError(error);
    },

    async verifyLinkToken(tokenHash) {
      const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: "email" });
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
