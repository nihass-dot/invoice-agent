import type { Metadata } from "next";
import { Suspense } from "react";
import { Upload } from "lucide-react";
import Link from "next/link";
import { getDashboard } from "@/features/dashboard/queries";
import { getInvoicePage } from "@/features/invoices/queries";
import { getMembershipForSlug } from "@/features/organizations/queries";
import { ROLE_LABELS } from "@/features/organizations/roles";
import { ArrivalHeading } from "../arrival";
import { Reveal } from "../reveal";
import { StatusIndicator } from "@/vendor/watermelon/StatusIndicator";
import { InvoiceSheet } from "./invoice-sheet";

export const metadata: Metadata = { title: "Dashboard" };

// The layout already guarantees the caller is a member (and renders not-found otherwise). This page
// reads the same cached membership to show it. It has its own <Suspense> because the layout's
// boundary does not cover navigations between pages inside /[orgSlug] (the layout stays mounted).
export default function OrgHomePage({ params }: PageProps<"/[orgSlug]">) {
  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-6 py-12">
      <Suspense fallback={<p className="text-muted">Loading...</p>}>
        <OrgDashboard params={params} />
      </Suspense>
    </main>
  );
}

async function OrgDashboard({ params }: { params: PageProps<"/[orgSlug]">["params"] }) {
  const { orgSlug } = await params;
  const membership = await getMembershipForSlug(orgSlug);
  if (!membership) return null;

  // The newest page of invoices, then the readings and approval runs of those invoices (specs 010 and 004).
  const invoices = await getInvoicePage(membership.org.id, undefined);
  const dashboard = await getDashboard(membership.org.id, invoices.rows, membership.role);

  return (
    <Reveal className="flex flex-col gap-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <ArrivalHeading className="text-4xl font-bold tracking-tight break-words">{membership.org.name}</ArrivalHeading>
          <p className="text-muted">
            Your role: <strong data-testid="org-role">{ROLE_LABELS[membership.role]}</strong>
          </p>
          {dashboard.needsLook > 0 && (
            <p className="mt-2 flex items-center gap-2.5 text-sm font-medium">
              <StatusIndicator state="attention" />
              {dashboard.needsLook === 1 ? "1 invoice needs a look" : `${dashboard.needsLook} invoices need a look`}
              {invoices.total > invoices.rows.length && ` in your latest ${invoices.rows.length}`}
            </p>
          )}
        </div>
        <Link href={`/${orgSlug}/invoices`} className="btn-primary">
          <Upload className="size-4" aria-hidden="true" />
          Upload an invoice
        </Link>
      </div>
      <InvoiceSheet orgSlug={orgSlug} total={invoices.total} rows={dashboard.rows} />
    </Reveal>
  );
}
