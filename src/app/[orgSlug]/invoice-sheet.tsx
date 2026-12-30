import { ArrowRight, Clock, FileText, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { STATE_LABELS, type Dashboard, type InvoiceState } from "@/features/dashboard/service";
import { formatUploadedAt } from "@/features/invoices/format";
import StatusMark from "@/vendor/react-bits/StatusMark";

// Every invoice that needs a look is listed, so the count above can always be traced. New uploads keep a place below them.
const SHOWN = 6;
const LATEST_AT_LEAST = 3;

const ICONS = {
  read: "done",
  needs_review: "warning",
  failed: "failed",
  reading: "running",
  unread: "file",
  queued: "file",
  processing: "running",
  awaiting_approval: "clock",
  overdue: "warning",
  approved: "done",
  approved_auto: "done",
  rejected: "failed",
  needs_attention: "warning",
} as const satisfies Record<InvoiceState, string>;

function StateTile({ state }: { state: InvoiceState }) {
  const icon = ICONS[state];
  const look = icon === "warning" || state === "failed";
  return (
    <span
      aria-hidden="true"
      className={`flex size-10 shrink-0 items-center justify-center rounded-lg ${look ? "bg-carbon text-on-accent" : "bg-soft text-link"}`}
    >
      {icon === "warning" && <TriangleAlert className="size-5" />}
      {icon === "file" && <FileText className="size-5" />}
      {icon === "clock" && <Clock className="size-5" />}
      {icon === "done" && <StatusMark status="done" size={20} doneColor="currentColor" />}
      {icon === "failed" && <StatusMark status="failed" size={20} errorColor="currentColor" />}
      {icon === "running" && <StatusMark status="running" size={20} />}
    </span>
  );
}

/** The dashboard's one list. File names come from uploads: they are only ever rendered as text. */
export function InvoiceSheet({ orgSlug, total, rows }: { orgSlug: string; total: number; rows: Dashboard["rows"] }) {
  const look = rows.filter((row) => row.reason !== null);
  const others = rows.filter((row) => row.reason === null).slice(0, Math.max(LATEST_AT_LEAST, SHOWN - look.length));
  return (
    <section aria-labelledby="latest-heading" className="card copies mr-3.5 flex flex-col p-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line px-5 py-4">
        <h2 id="latest-heading" className="text-lg font-semibold whitespace-nowrap">
          Latest uploads
        </h2>
        {total > 0 && (
          <Link href={`/${orgSlug}/invoices`} className="inline-flex items-center gap-1 text-sm whitespace-nowrap text-link">
            See all invoices ({total})
            <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="px-5 py-12 text-center text-muted">Nothing uploaded yet. Your first invoice will show here.</p>
      ) : (
        <ul className="divide-y divide-line">
          {[...look, ...others].map((row, index) => (
            <li
              key={row.id}
              className="rise relative flex items-center gap-4 px-5 py-3 transition-colors last:rounded-b-xl hover:bg-soft"
              style={{ animationDelay: `${Math.min(index, 8) * 50}ms` }}
            >
              <StateTile state={row.state} />
              <div className="min-w-0 flex-1">
                <Link href={`/${orgSlug}/invoices/${row.id}`} className="font-medium wrap-anywhere after:absolute after:inset-0">
                  {row.fileName}
                </Link>
                <p className="text-sm text-muted">
                  <span className="sm:hidden">{STATE_LABELS[row.state]}. </span>
                  {row.reason ?? formatUploadedAt(row.uploadedAt)}
                </p>
              </div>
              <span className="hidden text-sm text-muted sm:block">{STATE_LABELS[row.state]}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
