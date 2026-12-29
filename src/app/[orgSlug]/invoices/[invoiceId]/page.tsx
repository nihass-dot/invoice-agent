import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getInvoiceState } from "@/features/dashboard/queries";
import { STATE_LABELS } from "@/features/dashboard/service";
import { contentTypeLabel, formatBytes, formatUploadedAt } from "@/features/invoices/format";
import { getInvoiceExtractions } from "@/features/extractions/queries";
import { canDeleteInvoice } from "@/features/invoices/permissions";
import { getInvoiceById } from "@/features/invoices/queries";
import { getMembershipForSlug } from "@/features/organizations/queries";
import { DeleteForm } from "./delete-form";
import { ExtractionPanel } from "./extraction-panel";
import { TechnicalDetails } from "./technical-details";
import { Reveal } from "../../../reveal";

export const metadata: Metadata = { title: "Invoice details" };

export default function InvoiceDetailPage({ params }: PageProps<"/[orgSlug]/invoices/[invoiceId]">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 px-6 py-12">
      <Suspense fallback={<p className="text-muted">Loading...</p>}>
        <InvoiceDetail params={params} />
      </Suspense>
    </main>
  );
}

async function InvoiceDetail({ params }: { params: PageProps<"/[orgSlug]/invoices/[invoiceId]">["params"] }) {
  const { orgSlug, invoiceId } = await params;
  const membership = await getMembershipForSlug(orgSlug);
  if (!membership) notFound();

  // An unknown id, another organization's invoice, a pending upload and an id under the wrong slug all
  // show the same not-found page.
  const invoice = await getInvoiceById(invoiceId);
  if (!invoice || invoice.orgId !== membership.org.id) notFound();

  const runs = await getInvoiceExtractions(invoice.id);

  const rows: [string, string][] = [
    ["File type", contentTypeLabel(invoice.contentType)],
    ["Size", formatBytes(invoice.sizeBytes)],
    ["Uploaded by", invoice.uploaderEmail ?? "Former member"],
    ["Uploaded", formatUploadedAt(invoice.uploadedAt)],
    ["Status", STATE_LABELS[getInvoiceState(runs)]],
  ];

  return (
    <Reveal className="flex flex-col gap-6">
      <Link href={`/${orgSlug}/invoices`} className="text-link self-start text-sm">
        All invoices
      </Link>
      {/* An untrusted file name, shown as plain text. */}
      <h1 className="text-4xl font-bold tracking-tight wrap-anywhere" data-testid="invoice-name">
        {invoice.fileName}
      </h1>
      {/* A plain link to the route handler: it checks access and redirects to a 60-second signed link, so the
          signed address never appears on this page. A normal anchor, not <Link>, so nothing prefetches it. */}
      <div>
        <a
          href={`/${orgSlug}/invoices/${invoice.id}/download`}
          data-testid="download-link"
          className="btn-secondary"
        >
          Download original
        </a>
      </div>
      <dl className="card grid grid-cols-[max-content_1fr] gap-x-6 gap-y-3 text-sm" data-testid="invoice-details">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted">{label}</dt>
            <dd className="break-all">{value}</dd>
          </div>
        ))}
      </dl>
      <ExtractionPanel orgSlug={membership.org.slug} invoiceId={invoice.id} runs={runs} />
      <TechnicalDetails sha256={invoice.sha256} runs={runs} />
      {/* Only owners and admins are offered delete; the action and the database check the role again. */}
      {canDeleteInvoice(membership.role) && <DeleteForm orgSlug={membership.org.slug} invoiceId={invoice.id} />}
    </Reveal>
  );
}
