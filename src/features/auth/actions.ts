"use server";

import { redirect } from "next/navigation";
import { getEnv } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createAuthRepo } from "./repo";
import { requestMagicLink, signOut } from "./service";
import type { SignInState } from "./types";

const MESSAGES = {
  invalid_email: "Enter a valid email address.",
  rate_limited: "Too many sign-in emails. Wait a minute and try again.",
  unavailable: "We couldn't send the email. Please try again shortly.",
} as const;

export async function requestMagicLinkAction(
  _previous: SignInState,
  formData: FormData,
): Promise<SignInState> {
  const supabase = await createSupabaseServerClient();
  const result = await requestMagicLink(
    { email: formData.get("email"), next: formData.get("next") },
    { repo: createAuthRepo(supabase), appUrl: getEnv().NEXT_PUBLIC_APP_URL },
  );

  if (!result.ok) return { status: "error", message: MESSAGES[result.reason] };
  return { status: "sent", email: result.email };
}

export async function signOutAction(): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const result = await signOut({ repo: createAuthRepo(supabase) });
  // Never pretend to have signed the user out if their session cookies are still there.
  if (!result.ok) throw new Error("Sign-out failed. Please try again.");
  redirect("/sign-in");
}
