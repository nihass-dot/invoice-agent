import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { signOutAction } from "@/features/auth/actions";
import { getCurrentUser } from "@/features/auth/queries";
import { getMembershipForSlug } from "@/features/organizations/queries";
import { OrgSwitcher } from "./org-switcher";

// Membership guard for everything under /[orgSlug]. The session and `params` are request-time data
// (Cache Components), so the guard streams behind <Suspense>; the shell above it is neutral and
// says nothing about who is signed in or which organizations exist.
//
// A non-member and a non-existent organization get the same not-found page. Once streaming has
// started the HTTP status stays 200 (Next.js limitation); nothing about the organization is sent.
export default function OrgLayout({ children, params }: LayoutProps<"/[orgSlug]">) {
  return (
    <Suspense fallback={<p className="p-6 text-zinc-500 dark:text-zinc-400">Loading...</p>}>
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
      <header className="flex items-center justify-between border-b border-zinc-200 px-6 py-3 dark:border-zinc-800">
        <nav aria-label="Main" className="flex items-center gap-4">
          <Link href={`/${membership.org.slug}`} className="inline-flex min-h-6 items-center font-semibold" data-testid="org-name">
            {membership.org.name}
          </Link>
          <OrgSwitcher currentSlug={membership.org.slug} />
          <Link
            href={`/${membership.org.slug}/invoices`}
            className="inline-flex min-h-6 items-center text-sm text-zinc-600 underline dark:text-zinc-400"
          >
            Invoices
          </Link>
          <Link
            href={`/${membership.org.slug}/settings/members`}
            className="inline-flex min-h-6 items-center text-sm text-zinc-600 underline dark:text-zinc-400"
          >
            Members
          </Link>
        </nav>
        <form action={signOutAction}>
          <button type="submit" className="inline-flex min-h-6 items-center text-sm text-zinc-600 underline dark:text-zinc-400">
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
