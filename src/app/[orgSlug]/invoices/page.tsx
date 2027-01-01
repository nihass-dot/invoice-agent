import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getDashboard } from "@/features/dashboard/queries";
import { contentTypeLabel, formatBytes, formatUploadedAt } from "@/features/invoices/format";
import { canDeleteInvoice } from "@/features/invoices/permissions";
import { getInvoicePage } from "@/features/invoices/queries";
import { invoiceIdSchema } from "@/features/invoices/schema";
import { getMembershipForSlug } from "@/features/organizations/queries";
import { UploadForm } from "./upload-form";
import { Notice } from "../../arrival";
import { Reveal } from "../../reveal";
import { StateBadge } from "../state-badge";

export const metadata: Metadata = { title: "Invoices" };

// The layout above guarantees membership. This page reads `params` and `searchParams`, so its content sits in
// its own <Suspense>; the heading and the shell around it are static.
export default function InvoicesPage({ params, searchParams }: PageProps<"/[orgSlug]/invoices">) {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-8 px-6 py-12">
      <h1 className="text-4xl font-bold tracking-tight">Invoices</h1>
      <Suspense fallback={<p className="text-muted">Loading...</p>}>
        <InvoiceList params={params} searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function InvoiceList({
  params,
  searchParams,
}: {
  params: PageProps<"/[orgSlug]/invoices">["params"];
  searchParams: PageProps<"/[orgSlug]/invoices">["searchParams"];
}) {
  const { orgSlug } = await params;
  const { page: pageParam, notice, ref } = await searchParams;
  const membership = await getMembershipForSlug(orgSlug);
  if (!membership) notFound();

  const list = await getInvoicePage(membership.org.id, pageParam);
  const href = (page: number) => (page === 1 ? `/${orgSlug}/invoices` : `/${orgSlug}/invoices?page=${page}`);
  // A page past the end (an old bookmark after deletions) goes to the last page.
  if (list.clamped) redirect(href(list.page));

  // The same states as the dashboard, from the readings and approval runs of the invoices on this page.
  const dashboard = await getDashboard(membership.org.id, list.rows, membership.role);
  const states = new Map(dashboard.rows.map((row) => [row.id, row.state]));

  // After a delete whose file could not be removed, the person who deleted it is told, with the reference an
  // operator needs. Only owners and admins can delete, so only they see it; the id is checked before it is shown.
  const leftoverRef = invoiceIdSchema.safeParse(Array.isArray(ref) ? undefined : ref);
  const showLeftover = notice === "file_left" && leftoverRef.success && canDeleteInvoice(membership.role);

  return (
    <Reveal className="flex flex-col gap-8">
      {showLeftover && (
        <Notice className="rounded-md border border-foreground p-3 text-sm" data-testid="file-left-notice">
          The invoice was deleted, but its file could not be removed from storage and is still stored. It no longer
          counts or shows anywhere, and it will be removed automatically within a day. Its reference is{" "}
          <code className="break-all">
            {membership.org.id}/{leftoverRef.data}
          </code>
          .
        </Notice>
      )}
      {(notice === "deleted" || notice === "gone") && (
        <Notice className="text-sm" data-testid="deleted-notice">
          {notice === "deleted" ? "The invoice was deleted." : "That invoice is not here any more. Nothing was left to delete."}
        </Notice>
      )}
      <section className="card copies mr-3.5 flex flex-col gap-3" aria-labelledby="upload-heading">
        <h2 id="upload-heading" className="text-xl font-semibold">
          Upload an invoice
        </h2>
        <UploadForm orgSlug={membership.org.slug} />
      </section>

      <section className="card flex flex-col gap-3" aria-labelledby="list-heading">
        <h2 id="list-heading" className="text-xl font-semibold">
          All invoices <span className="text-base font-normal text-muted">({list.total})</span>
        </h2>

        {list.rows.length === 0 ? (
          <p className="text-muted" data-testid="no-invoices">
            No invoices yet. Upload the first one above.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm" data-testid="invoice-table">
              <caption className="sr-only">Invoices of this organization, newest first</caption>
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className="py-2 pr-4 font-medium">File</th>
                  <th scope="col" className="py-2 pr-4 font-medium">Status</th>
                  <th scope="col" className="py-2 pr-4 font-medium">Type</th>
                  <th scope="col" className="py-2 pr-4 font-medium">Size</th>
                  <th scope="col" className="py-2 pr-4 font-medium">Uploaded by</th>
                  <th scope="col" className="py-2 font-medium">Uploaded</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {list.rows.map((invoice) => (
                  <tr key={invoice.id} className="transition-colors hover:bg-soft" data-testid="invoice-row">
                    <td className="py-2 pr-4">
                      {/* File names are untrusted text: React escapes them, so HTML in a name shows as text. */}
                      <Link
                        href={`/${orgSlug}/invoices/${invoice.id}`}
                        className="inline-block min-w-40 font-medium text-link wrap-anywhere"
                      >
                        {invoice.fileName}
                      </Link>
                    </td>
                    <td className="py-2 pr-4">
                      <StateBadge state={states.get(invoice.id) ?? "unread"} />
                    </td>
                    <td className="py-2 pr-4">{contentTypeLabel(invoice.contentType)}</td>
                    <td className="py-2 pr-4">{formatBytes(invoice.sizeBytes)}</td>
                    <td className="py-2 pr-4">{invoice.uploaderEmail ?? "Former member"}</td>
                    <td className="py-2">{formatUploadedAt(invoice.uploadedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {(list.hasPrevious || list.hasNext) && (
          <nav aria-label="Pages" className="flex items-center justify-between text-sm">
            {list.hasPrevious ? (
              <Link href={href(list.page - 1)} className="text-link">
                Previous
              </Link>
            ) : (
              <span />
            )}
            <span data-testid="page-position">
              Page {list.page} of {list.totalPages}
            </span>
            {list.hasNext ? (
              <Link href={href(list.page + 1)} className="text-link">
                Next
              </Link>
            ) : (
              <span />
            )}
          </nav>
        )}
      </section>
    </Reveal>
  );
}
