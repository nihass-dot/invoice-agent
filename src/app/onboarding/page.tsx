import { Suspense } from "react";
import { redirect } from "next/navigation";
import { signOutAction } from "@/features/auth/actions";
import { createSupabaseServerClient } from "@/lib/supabase/server";

// Placeholder landing page after sign-in. T4 replaces this with "create your organization".
//
// Reading the session is request-time data (Cache Components), so everything that depends on the
// user streams in behind <Suspense>. The static shell below is deliberately neutral: it contains
// nothing that implies who is signed in.
export default function OnboardingPage() {
  return (
    <main className="mx-auto flex min-h-full max-w-md flex-1 flex-col justify-center gap-4 px-6 py-24">
      <Suspense fallback={<p className="text-zinc-500">Loading...</p>}>
        <SignedInContent />
      </Suspense>
    </main>
  );
}

async function SignedInContent() {
  const supabase = await createSupabaseServerClient();
  // getUser() asks the auth server to verify the token. Never rely on cookie contents alone.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/sign-in?next=%2Fonboarding");

  return (
    <>
      <h1 className="text-3xl font-semibold tracking-tight">You are signed in</h1>
      <p className="text-zinc-600 dark:text-zinc-400">
        Signed in as <strong data-testid="signed-in-email">{user.email}</strong>
      </p>
      <p className="text-sm text-zinc-500">
        Organizations arrive in the next task (spec 001, T4).
      </p>
      <form action={signOutAction}>
        <button
          type="submit"
          className="rounded-md border border-zinc-300 px-4 py-2 font-medium dark:border-zinc-700"
        >
          Sign out
        </button>
      </form>
    </>
  );
}
