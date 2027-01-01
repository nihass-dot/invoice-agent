import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { canDecide } from "@/features/approvals/permissions";
import { getApprovalQueue } from "@/features/approvals/queries";
import { formatMoney } from "@/features/extractions/format";
import { formatUploadedAt } from "@/features/invoices/format";
import { getMembershipForSlug } from "@/features/organizations/queries";
import { Reveal } from "../../reveal";
import { DecidersOnly } from "./deciders-only";
import { UrgencyBadge } from "./urgency-badge";

export const metadata: Metadata = { title: "Approvals" };

// Request data (`params`, `searchParams`, the session) is read inside <Suspense>; the shell around it is static.
export default function ApprovalsPage({ params, searchParams }: PageProps<"/[orgSlug]/approvals">) {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-8 px-6 py-12">
      <h1 className="text-4xl font-bold tracking-tight">Approvals</h1>
      <Suspense fallback={<p className="text-muted">Loading...</p>}>
        <Queue params={params} searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Queue({ params, searchParams }: Pick<PageProps<"/[orgSlug]/approvals">, "params" | "searchParams">) {
  const { orgSlug } = await params;
  const { page: pageParam } = await searchParams;
  const membership = await getMembershipForSlug(orgSlug);
  if (!membership) notFound();
  if (!canDecide(membership.role)) return <DecidersOnly orgSlug={orgSlug} />;

  const queue = await getApprovalQueue(membership.org.id, pageParam);
  const href = (page: number) => (page === 1 ? `/${orgSlug}/approvals` : `/${orgSlug}/approvals?page=${page}`);
  if (queue.clamped) redirect(href(queue.page));

  return (
    <Reveal>
      <section className="card flex flex-col gap-3" aria-labelledby="queue-heading">
        <h2 id="queue-heading" className="text-xl font-semibold">
          Waiting for a decision <span className="text-base font-normal text-muted">({queue.total})</span>
        </h2>
        {queue.rows.length === 0 ? (
          <p className="text-muted" data-testid="no-approvals">
            Nothing is waiting for a decision. Invoices that need a person appear here.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Invoices waiting for a decision, the earliest deadline first</caption>
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className="py-2 pr-4 font-medium">Vendor</th>
                  <th scope="col" className="py-2 pr-4 font-medium">Total</th>
                  <th scope="col" className="py-2 pr-4 font-medium">Due</th>
                  <th scope="col" className="py-2 pr-4 font-medium">Status</th>
                  <th scope="col" className="py-2 font-medium">Uploaded by</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {queue.rows.map((task) => (
                  <tr key={task.taskId} className="transition-colors hover:bg-soft" data-testid="approval-row">
                    <td className="py-2 pr-4">
                      {/* Vendor and file names are untrusted text: React escapes them. */}
                      <Link
                        href={`/${orgSlug}/approvals/${task.taskId}`}
                        className="inline-block min-w-40 font-medium text-link wrap-anywhere"
                      >
                        {task.vendorName ?? task.fileName}
                      </Link>
                      {task.vendorName === null && <span className="block text-muted">Vendor not found</span>}
                    </td>
                    <td className="py-2 pr-4">
                      {formatMoney(task.totalMinor, task.currency) ?? <span className="text-muted">Not found</span>}
                      {task.corrected && <span className="block text-muted">Corrected by a person</span>}
                    </td>
                    <td className="py-2 pr-4">{formatUploadedAt(task.dueAt)}</td>
                    <td className="py-2 pr-4">
                      <UrgencyBadge urgency={task.urgency} />
                    </td>
                    <td className="py-2 wrap-anywhere">{task.uploaderEmail ?? "Former member"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {queue.totalPages > 1 && (
          <nav aria-label="Pages" className="flex items-center justify-between text-sm">
            {queue.page > 1 ? (
              <Link href={href(queue.page - 1)} className="text-link">
                Previous
              </Link>
            ) : (
              <span />
            )}
            <span>
              Page {queue.page} of {queue.totalPages}
            </span>
            {queue.page < queue.totalPages ? (
              <Link href={href(queue.page + 1)} className="text-link">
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
