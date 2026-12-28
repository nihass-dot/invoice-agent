import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { signOutAction } from "@/features/auth/actions";
import { getCurrentUser } from "@/features/auth/queries";
import { getMembershipForSlug } from "@/features/organizations/queries";
import { NavLink } from "./nav-link";
import { OrgSwitcher } from "./org-switcher";

// Membership guard for everything under /[orgSlug]. The session and `params` are request-time data
// (Cache Components), so the guard streams behind <Suspense>; the shell above it is neutral and
// says nothing about who is signed in or which organizations exist.
//
// A non-member and a non-existent organization get the same not-found page. Once streaming has
// started the HTTP status stays 200 (Next.js limitation); nothing about the organization is sent.
export default function OrgLayout({ children, params }: LayoutProps<"/[orgSlug]">) {
  return (
    <Suspense fallback={<p className="p-6 text-muted">Loading...</p>}>
      <OrgGuard params={params}>{children}</OrgGuard>
    </Suspense>
  );
}

async function OrgGuard({
  params,
  children,
}: {
  params: LayoutProps<"/[orgSlug]">["params"];
  children: React.ReactNode;
}) {
  const { orgSlug } = await params;

  const user = await getCurrentUser();
  if (!user) redirect(`/sign-in?next=${encodeURIComponent(`/${orgSlug}`)}`);

  const membership = await getMembershipForSlug(orgSlug);
  if (!membership) notFound();

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:px-6 focus:py-2 focus:underline"
      >
        Skip to main content
      </a>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-surface px-6 py-3">
        <nav aria-label="Main" className="flex flex-wrap items-center gap-3">
          <Link href={`/${membership.org.slug}`} className="inline-flex min-h-8 items-center gap-2 font-semibold before:size-3 before:rounded before:bg-accent" data-testid="org-name">
            {membership.org.name}
          </Link>
          <OrgSwitcher currentSlug={membership.org.slug} />
          <NavLink href={`/${membership.org.slug}/invoices`}>Invoices</NavLink>
          <NavLink href={`/${membership.org.slug}/settings/members`}>Members</NavLink>
        </nav>
        <form action={signOutAction}>
          <button type="submit" className="btn-secondary py-1">
            Sign out
          </button>
        </form>
      </header>
      <div id="main-content" tabIndex={-1} className="flex flex-1 flex-col">
        {children}
      </div>
    </div>
  );
}
