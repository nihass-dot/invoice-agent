import { safeNextPath } from "./next-path";
import { signInSchema } from "./schema";

/** What the service needs from the data layer. Implemented in repo.ts, faked in tests. */
export type AuthRepoError = { status?: number; code?: string } | null;

export type CurrentUser = { id: string; email: string | null };

export interface AuthRepo {
  /** Asks the auth server who the caller is (never trusts cookie contents alone). */
  getUser(): Promise<CurrentUser | null>;
  sendMagicLink(email: string, redirectTo: string): Promise<AuthRepoError>;
  exchangeCodeForSession(code: string): Promise<AuthRepoError>;
  /** `global` revokes every session of the user; `local` only clears this browser's cookies. */
  signOut(scope: "global" | "local"): Promise<AuthRepoError>;
}

export type RequestMagicLinkResult =
  | { ok: true; email: string }
  | { ok: false; reason: "invalid_email" | "rate_limited" | "unavailable" };

export type CompleteSignInResult = { ok: boolean };

const RATE_LIMIT_CODES = new Set([
  "over_email_send_rate_limit",
  "over_request_rate_limit",
]);

function isRateLimited(error: NonNullable<AuthRepoError>): boolean {
  return error.status === 429 || (!!error.code && RATE_LIMIT_CODES.has(error.code));
}

/**
 * Sends a magic link. The response is the same whether or not the email already has an account
 * (Supabase creates the account on first sign-in), so this cannot be used to probe for users.
 */
export async function requestMagicLink(
  input: { email: unknown; next: unknown },
  deps: { repo: AuthRepo; appUrl: string },
): Promise<RequestMagicLinkResult> {
  const parsed = signInSchema.safeParse({ email: input.email });
  if (!parsed.success) return { ok: false, reason: "invalid_email" };

  const next = safeNextPath(input.next);
  const origin = new URL(deps.appUrl).origin;
  const redirectTo = `${origin}/auth/callback?next=${encodeURIComponent(next)}`;

  const error = await deps.repo.sendMagicLink(parsed.data.email, redirectTo);
  if (error) {
    return { ok: false, reason: isRateLimited(error) ? "rate_limited" : "unavailable" };
  }
  return { ok: true, email: parsed.data.email };
}

/** Exchanges the one-time code from the magic link for a session. */
export async function completeSignIn(
  input: { code: unknown },
  deps: { repo: AuthRepo },
): Promise<CompleteSignInResult> {
  if (typeof input.code !== "string" || input.code.length === 0 || input.code.length > 512) {
    return { ok: false };
  }
  const error = await deps.repo.exchangeCodeForSession(input.code);
  return { ok: !error };
}

export type SignOutResult = { ok: boolean; revokedEverywhere: boolean };

/**
 * Signs the user out of every device. If the auth server cannot be reached, the global sign-out
 * fails without touching the local session, so fall back to clearing this browser's cookies:
 * a sign-out must never leave the person signed in here.
 */
export async function signOut(deps: { repo: AuthRepo }): Promise<SignOutResult> {
  const globalError = await deps.repo.signOut("global");
  if (!globalError) return { ok: true, revokedEverywhere: true };

  const localError = await deps.repo.signOut("local");
  return { ok: !localError, revokedEverywhere: false };
}

/** The verified signed-in user, or null. */
export async function getCurrentUser(deps: { repo: AuthRepo }): Promise<CurrentUser | null> {
  return deps.repo.getUser();
}
