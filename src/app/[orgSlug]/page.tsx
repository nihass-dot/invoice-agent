import { Suspense } from "react";
import { getMembershipForSlug } from "@/features/organizations/queries";

// The layout already guarantees the caller is a member (and renders not-found otherwise). This page
// reads the same cached membership to show it. It has its own <Suspense> because the layout's
// boundary does not cover navigations between pages inside /[orgSlug] (the layout stays mounted).
// T5 onwards adds real content here.
export default function OrgHomePage({ params }: PageProps<"/[orgSlug]">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-3 px-6 py-16">
      <Suspense fallback={<p className="text-zinc-500 dark:text-zinc-400">Loading...</p>}>
        <OrgSummary params={params} />
      </Suspense>
    </main>
  );
}

async function OrgSummary({ params }: { params: PageProps<"/[orgSlug]">["params"] }) {
  const { orgSlug } = await params;
  const membership = await getMembershipForSlug(orgSlug);
  if (!membership) return null;

  return (
    <>
      <h1 className="text-3xl font-semibold tracking-tight">{membership.org.name}</h1>
      <p className="text-zinc-600 dark:text-zinc-400">
        Your role: <strong data-testid="org-role">{membership.role}</strong>
      </p>
      <p className="text-sm text-zinc-500 dark:text-zinc-400">
        Invitations and member management arrive in the next tasks (spec 001, T5 to T7).
      </p>
    </>
  );
}
