"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { parseClientAddress } from "@/features/limits/client-address";
import type { SignInAction } from "@/features/limits/policy";
import { signInLimitReached } from "@/features/limits/service";
import { getClientAddressHeader, getLimitStore, reportUnavailable } from "@/features/limits/store";
import { getEnv } from "@/lib/env";
import { logEvent } from "@/lib/log";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { safeNextPath } from "./next-path";
import { createAuthRepo } from "./repo";
import { requestMagicLink, signInWithCode, signInWithLink, signOut } from "./service";
import type { SignInState, VerifySignInState } from "./types";

const REQUEST_MESSAGES = {
  invalid_email: "Enter a valid email address.",
  rate_limited: "Too many sign-in emails. Wait a few minutes and try again.",
  unavailable: "We couldn't send the email. Please try again shortly.",
} as const;

const TOO_MANY_ATTEMPTS = "Too many attempts. Wait a few minutes and try again.";
const SIGN_IN_UNAVAILABLE = "We couldn't sign you in just now. Please try again shortly.";

const CODE_MESSAGES = {
  rejected: "That code is wrong or has expired. Check the newest email, or ask for a new one.",
  rate_limited: TOO_MANY_ATTEMPTS,
  unavailable: SIGN_IN_UNAVAILABLE,
} as const;

const LINK_MESSAGES = {
  rejected: "This link has expired or was already used. Ask for a new email.",
  rate_limited: TOO_MANY_ATTEMPTS,
  unavailable: SIGN_IN_UNAVAILABLE,
} as const;

/** Spec 008 rule 7. Without Redis, or when it fails, the attempt goes ahead and Supabase's own limits apply. */
async function isWithinLimit(action: SignInAction, email: string | null): Promise<boolean> {
  const header = getClientAddressHeader();
  const clientAddress = header ? parseClientAddress((await headers()).get(header)) : null;
  const scope = await signInLimitReached(
    action,
    { clientAddress, email },
    { store: getLimitStore(), onUnavailable: reportUnavailable },
  );
  if (scope) logEvent("rate_limited", { action, scope });
  return scope === null;
}

export async function requestMagicLinkAction(
  _previous: SignInState,
  formData: FormData,
): Promise<SignInState> {
  const supabase = await createSupabaseServerClient();
  const result = await requestMagicLink(
    { email: formData.get("email"), next: formData.get("next") },
    {
      repo: createAuthRepo(supabase),
      appUrl: getEnv().NEXT_PUBLIC_APP_URL,
      withinLimit: (email) => isWithinLimit("sign_in_email", email),
    },
  );

  if (!result.ok) return { status: "error", message: REQUEST_MESSAGES[result.reason] };
  return { status: "sent", email: result.email };
}

/** Form fields: `email`, `code`, `next`. */
export async function signInWithCodeAction(
  _previous: VerifySignInState,
  formData: FormData,
): Promise<VerifySignInState> {
  const supabase = await createSupabaseServerClient();
  const result = await signInWithCode(
    { email: formData.get("email"), code: formData.get("code") },
    { repo: createAuthRepo(supabase), withinLimit: (email) => isWithinLimit("sign_in_code", email) },
  );

  if (!result.ok) return { status: "error", message: CODE_MESSAGES[result.reason] };
  redirect(safeNextPath(formData.get("next")));
}

/** Form fields: `token_hash`, `next`. */
export async function signInWithLinkAction(
  _previous: VerifySignInState,
  formData: FormData,
): Promise<VerifySignInState> {
  const supabase = await createSupabaseServerClient();
  const result = await signInWithLink(
    { tokenHash: formData.get("token_hash") },
    // The link does not say whose it is, so only the visitor's address can be counted.
    { repo: createAuthRepo(supabase), withinLimit: () => isWithinLimit("sign_in_code", null) },
  );

  if (!result.ok) return { status: "error", message: LINK_MESSAGES[result.reason] };
  redirect(safeNextPath(formData.get("next")));
}

export async function signOutAction(): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const result = await signOut({ repo: createAuthRepo(supabase) });
  // Never pretend to have signed the user out if their session cookies are still there.
  if (!result.ok) throw new Error("Sign-out failed. Please try again.");
  redirect("/sign-in");
}
