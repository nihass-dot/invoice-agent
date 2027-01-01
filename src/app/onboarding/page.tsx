import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { signOutAction } from "@/features/auth/actions";
import Link from "next/link";
import { getCurrentUser } from "@/features/auth/queries";
import { getMyOrganizations } from "@/features/organizations/queries";
import { ROLE_LABELS } from "@/features/organizations/roles";
import { Notice } from "../arrival";
import { CreateOrgForm } from "./create-org-form";
import { Reveal } from "../reveal";

export const metadata: Metadata = { title: "Organizations" };

// Landing page after sign-in: create your first organization.
//
// Reading the session is request-time data (Cache Components), so everything that depends on the
// user streams in behind <Suspense>. The static shell below is deliberately neutral: it contains
// nothing that implies who is signed in.
export default function OnboardingPage({ searchParams }: PageProps<"/onboarding">) {
  return (
    <main className="backdrop flex flex-1 flex-col items-center justify-center px-6 py-16">
      <Reveal className="card copies flex w-full max-w-md flex-col gap-5 p-8">
      <Suspense fallback={<p className="text-muted">Loading...</p>}>
        <SignedInContent searchParams={searchParams} />
      </Suspense>
      </Reveal>
    </main>
  );
}

async function SignedInContent({ searchParams }: { searchParams: PageProps<"/onboarding">["searchParams"] }) {
  // Asks the auth server to verify the token. Never rely on cookie contents alone.
  const user = await getCurrentUser();

  if (!user) redirect("/sign-in?next=%2Fonboarding");

  const organizations = await getMyOrganizations();
  const { notice } = await searchParams;

  return (
    <>
      {notice === "left" && (
        <Notice className="text-sm" data-testid="left-notice">
          You left the organization.
        </Notice>
      )}
      {organizations.length > 0 && (
        <section className="flex flex-col gap-2" aria-labelledby="mine-heading">
          <h2 id="mine-heading" className="text-xl font-semibold">
            Your organizations
          </h2>
          <ul className="flex flex-col gap-1" data-testid="my-organizations">
            {organizations.map(({ org, role }) => (
              <li key={org.id}>
                <Link href={`/${org.slug}`} className="text-link">
                  {org.name}
                </Link>{" "}
                <span className="text-sm text-muted">{ROLE_LABELS[role]}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <h1 className="text-3xl font-semibold tracking-tight">
        {organizations.length > 0 ? "Create another organization" : "Create your organization"}
      </h1>
      <p className="text-muted">
        Signed in as <strong data-testid="signed-in-email">{user.email}</strong>
      </p>
      <CreateOrgForm />
      <form action={signOutAction}>
        <button
          type="submit"
          className="btn-secondary w-full"
        >
          Sign out
        </button>
      </form>
    </>
  );
}
