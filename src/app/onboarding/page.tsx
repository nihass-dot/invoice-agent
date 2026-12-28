import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { signOutAction } from "@/features/auth/actions";
import Link from "next/link";
import { getCurrentUser } from "@/features/auth/queries";
import { getMyOrganizations } from "@/features/organizations/queries";
import { CreateOrgForm } from "./create-org-form";

export const metadata: Metadata = { title: "Organizations" };

// Landing page after sign-in: create your first organization.
//
// Reading the session is request-time data (Cache Components), so everything that depends on the
// user streams in behind <Suspense>. The static shell below is deliberately neutral: it contains
// nothing that implies who is signed in.
export default function OnboardingPage() {
  return (
    <main className="mx-auto flex min-h-full max-w-md flex-1 flex-col justify-center gap-4 px-6 py-24">
      <Suspense fallback={<p className="text-zinc-500 dark:text-zinc-400">Loading...</p>}>
        <SignedInContent />
      </Suspense>
    </main>
  );
}

async function SignedInContent() {
  // Asks the auth server to verify the token. Never rely on cookie contents alone.
  const user = await getCurrentUser();

  if (!user) redirect("/sign-in?next=%2Fonboarding");

  const organizations = await getMyOrganizations();

  return (
    <>
      {organizations.length > 0 && (
        <section className="flex flex-col gap-2" aria-labelledby="mine-heading">
          <h2 id="mine-heading" className="text-xl font-semibold">
            Your organizations
          </h2>
          <ul className="flex flex-col gap-1" data-testid="my-organizations">
            {organizations.map(({ org, role }) => (
              <li key={org.id}>
                <Link href={`/${org.slug}`} className="underline">
                  {org.name}
                </Link>{" "}
                <span className="text-sm text-zinc-500 dark:text-zinc-400">{role}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <h1 className="text-3xl font-semibold tracking-tight">
        {organizations.length > 0 ? "Create another organization" : "Create your organization"}
      </h1>
      <p className="text-zinc-600 dark:text-zinc-400">
        Signed in as <strong data-testid="signed-in-email">{user.email}</strong>
      </p>
      <CreateOrgForm />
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
