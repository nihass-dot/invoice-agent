import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { blockMessage, ruleReason } from "@/features/approvals/messages";
import { approvalBlock, canDecide } from "@/features/approvals/permissions";
import { getApprovalTask, getInvoiceTimeline } from "@/features/approvals/queries";
import { getCurrentUser } from "@/features/auth/queries";
import { getInvoiceExtractions } from "@/features/extractions/queries";
import { formatUploadedAt } from "@/features/invoices/format";
import { getInvoiceById } from "@/features/invoices/queries";
import { getMembershipForSlug } from "@/features/organizations/queries";
import { Reveal } from "../../../reveal";
import { ReadingDetails } from "../../reading-details";
import { TimelinePanel } from "../../timeline-panel";
import { DecidersOnly } from "../deciders-only";
import { UrgencyBadge } from "../urgency-badge";
import { DecisionForm } from "./decision-form";

export const metadata: Metadata = { title: "Approve an invoice" };

export default function ApprovalTaskPage({ params }: PageProps<"/[orgSlug]/approvals/[taskId]">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 px-6 py-12">
      <Suspense fallback={<p className="text-muted">Loading...</p>}>
        <Task params={params} />
      </Suspense>
    </main>
  );
}

async function Task({ params }: Pick<PageProps<"/[orgSlug]/approvals/[taskId]">, "params">) {
  const { orgSlug, taskId } = await params;
  const membership = await getMembershipForSlug(orgSlug);
  if (!membership) notFound();
  if (!canDecide(membership.role)) {
    return (
      <>
        <h1 className="text-4xl font-bold tracking-tight">Approvals</h1>
        <DecidersOnly orgSlug={orgSlug} />
      </>
    );
  }

  // An unknown id and another organization's task show the same not-found page.
  const task = await getApprovalTask(membership.org.id, taskId);
  if (!task) notFound();
  const [user, invoice, runs, timeline] = await Promise.all([
    getCurrentUser(),
    getInvoiceById(task.invoiceId),
    getInvoiceExtractions(task.invoiceId),
    getInvoiceTimeline(task.invoiceId),
  ]);
  if (!invoice) notFound();

  // The reading named by the task, not the newest one: it is what a decision is checked against (rule 9).
  const reading = runs.find((run) => run.id === task.extractionId);
  const block = approvalBlock({
    role: membership.role,
    isUploader: invoice.uploaderEmail !== null && invoice.uploaderEmail === user?.email,
    totalMinor: reading?.totalMinor ?? null,
    currency: reading?.currency ?? null,
  });

  return (
    <Reveal className="flex flex-col gap-6">
      <Link href={`/${orgSlug}/approvals`} className="text-link self-start text-sm">
        All approvals
      </Link>
      {/* An untrusted file name, shown as plain text. */}
      <h1 className="text-4xl font-bold tracking-tight wrap-anywhere" data-testid="task-invoice-name">
        {invoice.fileName}
      </h1>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 text-sm">
        {/* A normal anchor, not <Link>, so nothing prefetches the download. */}
        <a href={`/${orgSlug}/invoices/${invoice.id}/download`} className="btn-secondary">
          Download original
        </a>
        <span className="text-muted wrap-anywhere">Uploaded by {invoice.uploaderEmail ?? "a former member"}</span>
        {task.status === "pending" && (
          <span className="flex flex-wrap items-center gap-2">
            <UrgencyBadge urgency={task.urgency} />
            <span className="text-muted">Due {formatUploadedAt(task.dueAt)}</span>
          </span>
        )}
      </div>

      {task.reasons.length > 0 && (
        <section className="card flex flex-col gap-2 text-sm" aria-labelledby="reasons-heading">
          <h2 id="reasons-heading" className="text-xl font-semibold">
            Why a person decides
          </h2>
          <ul className="list-disc pl-5" data-testid="task-reasons">
            {task.reasons.map((reason) => (
              <li key={reason}>{ruleReason(reason)}</li>
            ))}
          </ul>
        </section>
      )}

      <section className="card flex flex-col gap-3" aria-labelledby="reading-heading" data-testid="task-reading">
        <h2 id="reading-heading" className="text-xl font-semibold">
          What was read
        </h2>
        {reading ? (
          <>
            <p className="text-sm text-muted">An AI read these details and can be wrong. Check them against the original.</p>
            <ReadingDetails run={reading} />
          </>
        ) : (
          <p className="text-sm">Nothing could be read from this invoice. Open the original to see what it says.</p>
        )}
      </section>

      <section className="card copies mr-3.5 flex flex-col gap-4" aria-labelledby="decision-heading">
        <h2 id="decision-heading" className="text-xl font-semibold">
          Decision
        </h2>
        <DecisionForm
          orgSlug={membership.org.slug}
          taskId={task.id}
          extractionId={reading?.id ?? null}
          open={task.status === "pending"}
          blocked={block && blockMessage(block)}
        />
        {task.status !== "pending" && (
          <div className="flex flex-col gap-1 text-sm" data-testid="task-outcome">
            <p className="font-medium">
              {task.status === "expired"
                ? "Nobody decided in time, so this invoice was neither approved nor rejected."
                : `${task.status === "approved" ? "Approved" : "Rejected"}${task.decision ? ` on ${formatUploadedAt(task.decision.decidedAt)}` : ""}.`}
            </p>
            {task.decision?.selfApproved && <p>The owner who uploaded this invoice approved it.</p>}
            {/* A person's own words: plain text. */}
            {task.decision?.reason && <p className="wrap-anywhere">Reason: {task.decision.reason}</p>}
          </div>
        )}
      </section>

      <TimelinePanel entries={timeline} />
    </Reveal>
  );
}
