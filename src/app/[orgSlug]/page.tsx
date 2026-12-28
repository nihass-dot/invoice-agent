import { Suspense } from "react";
import Link from "next/link";
import { formatUploadedAt } from "@/features/invoices/format";
import { getInvoicePage } from "@/features/invoices/queries";
import { getMembershipForSlug } from "@/features/organizations/queries";
import { Reveal } from "../reveal";

// The layout already guarantees the caller is a member (and renders not-found otherwise). This page
// reads the same cached membership to show it. It has its own <Suspense> because the layout's
// boundary does not cover navigations between pages inside /[orgSlug] (the layout stays mounted).
export default function OrgHomePage({ params }: PageProps<"/[orgSlug]">) {
  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-6 py-12">
      <Suspense fallback={<p className="text-muted">Loading...</p>}>
        <OrgSummary params={params} />
      </Suspense>
    </main>
  );
}

async function OrgSummary({ params }: { params: PageProps<"/[orgSlug]">["params"] }) {
  const { orgSlug } = await params;
  const membership = await getMembershipForSlug(orgSlug);
  if (!membership) return null;

  const invoices = await getInvoicePage(membership.org.id, undefined);
  const recent = invoices.rows.slice(0, 5);

  return (
    <Reveal className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-3xl font-semibold tracking-tight">{membership.org.name}</h1>
        <p className="text-muted">
          Your role: <strong data-testid="org-role">{membership.role}</strong>
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Link href={`/${orgSlug}/invoices`} className="card flex flex-col gap-1 hover:border-accent">
          <span className="text-3xl font-semibold">{invoices.total}</span>
          <span className="text-sm text-muted">Uploaded: open the invoice list</span>
        </Link>
        <Link href={`/${orgSlug}/settings/members`} className="card flex flex-col justify-end gap-1 hover:border-accent">
          <span className="text-lg font-semibold">Your team</span>
          <span className="text-sm text-muted">People, roles and invitations</span>
        </Link>
      </div>
      <section className="card flex flex-col gap-3" aria-labelledby="recent-heading">
        <h2 id="recent-heading" className="text-lg font-semibold">
          Recent uploads
        </h2>
        {recent.length === 0 ? (
          <p className="text-sm text-muted">Nothing uploaded yet.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line text-sm">
            {recent.map((invoice) => (
              <li key={invoice.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <Link href={`/${orgSlug}/invoices/${invoice.id}`} className="text-link break-all">
                  {invoice.fileName}
                </Link>
                <span className="text-muted">{formatUploadedAt(invoice.uploadedAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Reveal>
  );
}
