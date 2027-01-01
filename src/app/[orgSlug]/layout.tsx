import { Suspense } from "react";
import { FileText, LayoutDashboard, SlidersHorizontal, Stamp, Users } from "lucide-react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { signOutAction } from "@/features/auth/actions";
import { getCurrentUser } from "@/features/auth/queries";
import { canDecide, canEditSettings } from "@/features/approvals/permissions";
import { getMembershipForSlug } from "@/features/organizations/queries";
import { BrandMark } from "../brand-mark";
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
    <div className="flex min-h-full flex-1 flex-col bg-night md:flex-row">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:text-white focus:px-6 focus:py-2 focus:underline"
      >
        Skip to main content
      </a>
      <header className="night flex flex-wrap items-center justify-between gap-3 px-4 py-3 md:sticky md:top-0 md:z-20 md:h-dvh md:w-60 md:border-r md:shrink-0 md:flex-col md:flex-nowrap md:items-stretch md:py-5">
        <nav aria-label="Main" className="flex flex-wrap items-center gap-x-3 gap-y-2 md:flex-col md:flex-nowrap md:items-stretch">
          <Link href={`/${membership.org.slug}`} className="inline-flex min-h-8 min-w-0 items-center gap-2 px-2 font-semibold break-words" data-testid="org-name">
            <BrandMark className="size-7 shrink-0" />
            {membership.org.name}
          </Link>
          <div className="px-2 md:mb-4">
            <OrgSwitcher currentSlug={membership.org.slug} />
          </div>
          <NavLink href={`/${membership.org.slug}`} exact>
            <LayoutDashboard className="size-4" aria-hidden="true" />
            Dashboard
          </NavLink>
          <NavLink href={`/${membership.org.slug}/invoices`}>
            <FileText className="size-4" aria-hidden="true" />
            Invoices
          </NavLink>
          {canDecide(membership.role) && (
            <NavLink href={`/${membership.org.slug}/approvals`}>
              <Stamp className="size-4" aria-hidden="true" />
              Approvals
            </NavLink>
          )}
          <NavLink href={`/${membership.org.slug}/settings/members`}>
            <Users className="size-4" aria-hidden="true" />
            Members
          </NavLink>
          {canEditSettings(membership.role) && (
            <NavLink href={`/${membership.org.slug}/settings/approvals`}>
              <SlidersHorizontal className="size-4" aria-hidden="true" />
              Approval settings
            </NavLink>
          )}
        </nav>
        <form action={signOutAction} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 md:flex-col md:items-stretch">
          {/* A sign-in link works on any device, so every page says whose account this is (spec 001). */}
          <p className="min-w-0 px-2 text-xs wrap-anywhere text-muted" data-testid="signed-in-as">
            {user.email}
          </p>
          <button type="submit" className="btn-secondary py-1 md:w-full">
            Sign out
          </button>
        </form>
      </header>
      <div id="main-content" tabIndex={-1} className="flex min-w-0 flex-1 flex-col rounded-t-2xl border border-line bg-background md:my-2 md:mr-2 md:rounded-2xl">
        {children}
      </div>
    </div>
  );
}
