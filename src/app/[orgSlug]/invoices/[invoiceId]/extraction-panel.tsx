import {
  countedRuns,
  formatConfidence,
  formatDay,
  formatDuration,
  formatMoney,
  MAX_COUNTED_RUNS,
} from "@/features/extractions/format";
import { failedRunMessage, problemMessage, STATUS_LABELS } from "@/features/extractions/messages";
import type { ExtractionRun } from "@/features/extractions/service";
import { formatUploadedAt } from "@/features/invoices/format";
import StatusMark from "@/vendor/react-bits/StatusMark";
import { ExtractionForm } from "./extraction-form";

const FIELD_ROWS = [
  ["vendor_name", "Vendor"],
  ["invoice_number", "Invoice number"],
  ["invoice_date", "Invoice date"],
  ["due_date", "Due date"],
  ["currency", "Currency"],
  ["total_minor", "Total"],
  ["tax_minor", "Tax"],
] as const;

function fieldValue(run: ExtractionRun, name: (typeof FIELD_ROWS)[number][0]): string | null {
  switch (name) {
    case "vendor_name":
      return run.vendorName;
    case "invoice_number":
      return run.invoiceNumber;
    case "invoice_date":
      return formatDay(run.invoiceDate);
    case "due_date":
      return formatDay(run.dueDate);
    case "currency":
      return run.currency;
    case "total_minor":
      return formatMoney(run.totalMinor, run.currency);
    case "tax_minor":
      return formatMoney(run.taxMinor, run.currency);
  }
}

const RUN_MARKS = { running: "running", succeeded: "done", needs_review: "pending", failed: "failed" } as const;

/** The confidence as a bar. Decoration: the percentage beside it says the same. */
function SureBar({ sure }: { sure: number | null | undefined }) {
  const share = Math.min(1, Math.max(0, sure ?? 0));
  return (
    <span aria-hidden="true" className="mt-1 block h-1.5 max-w-48 overflow-hidden rounded-full bg-soft">
      <span className={`block h-full rounded-full ${share < 0.7 ? "bg-carbon" : "bg-approve"}`} style={{ width: `${share * 100}%` }} />
    </span>
  );
}

/**
 * What the agent read from the invoice, with how sure it was and where the answer came from. Everything in a run came
 * from the content of an uploaded file, so it is untrusted: it is only ever rendered as text, and a stored problem word
 * is shown through a fixed lookup, never as it is stored.
 */
export function ExtractionPanel({
  orgSlug,
  invoiceId,
  runs,
}: {
  orgSlug: string;
  invoiceId: string;
  /** Newest first. */
  runs: ExtractionRun[];
}) {
  const latest = runs.find((run) => run.status === "succeeded" || run.status === "needs_review");
  const used = countedRuns(runs);

  return (
    <section className="card copies mr-3.5 flex flex-col gap-4" aria-labelledby="extraction-heading" data-testid="extraction-panel">
      <h2 id="extraction-heading" className="text-xl font-semibold tracking-tight">
        Extraction
      </h2>
      <p className="text-sm text-muted">
        An AI reads the invoice and fills in the details below. It can be wrong: check them against the original.
      </p>
      <ExtractionForm orgSlug={orgSlug} invoiceId={invoiceId} hasRuns={runs.length > 0} />
      <p className="text-xs text-muted" data-testid="extraction-count">
        {Math.min(used, MAX_COUNTED_RUNS)} of {MAX_COUNTED_RUNS} readings used for this invoice.
      </p>

      {latest ? (
        <div className="flex flex-col gap-3" data-testid="extraction-result">
          <h3 className="text-base font-medium">
            Latest reading{" "}
            <span className="text-sm font-normal text-muted">
              ({formatUploadedAt(latest.finishedAt ?? latest.startedAt)})
            </span>
          </h3>
          {latest.problems.length > 0 && (
            <div role="group" aria-label="Problems found" className="rounded-md bg-carbon p-3 text-sm text-on-accent">
              <p className="font-medium">{STATUS_LABELS.needs_review}</p>
              <ul className="list-disc pl-5" data-testid="extraction-problems">
                {latest.problems.map((problem, index) => (
                  <li key={`${problem}-${index}`}>{problemMessage(problem)}</li>
                ))}
              </ul>
            </div>
          )}
          <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm" data-testid="extraction-fields">
            {FIELD_ROWS.map(([name, label]) => {
              const value = fieldValue(latest, name);
              const confidence = formatConfidence(latest.confidence[name]);
              return (
                <div key={name} className="contents" data-testid={`field-${name}`}>
                  <dt className="font-medium">{label}</dt>
                  {/* Text from the file: plain text only, and long unbroken strings may not stretch the page. */}
                  <dd className="break-all">
                    <span data-testid={`field-${name}-value`}>
                      {value ?? <span className="text-muted">Not found</span>}
                    </span>
                    {value !== null && confidence && (
                      <span className="text-muted">
                        {" ("}
                        <span data-testid={`field-${name}-confidence`}>{confidence} sure</span>
                        {")"}
                      </span>
                    )}
                    {value !== null && confidence && <SureBar sure={latest.confidence[name]} />}
                  </dd>
                </div>
              );
            })}
          </dl>
          <p className="text-sm" data-testid="extraction-overall">
            Overall confidence: {formatConfidence(latest.overallConfidence) ?? "unknown"}
          </p>
          <p className="text-xs text-muted" data-testid="extraction-provenance">
            Read by {latest.provider ?? "unknown"} ({latest.model ?? "unknown model"}), prompt {latest.promptVersion ?? "unknown"},{" "}
            {latest.usedVision ? "by looking at the image" : "from the file's text"}, {latest.inputTokens ?? 0} tokens in and{" "}
            {latest.outputTokens ?? 0} out
            {formatDuration(latest.durationMs) ? `, ${formatDuration(latest.durationMs)}` : ""}.
          </p>
        </div>
      ) : (
        runs.length === 0 && (
          <p className="text-sm" data-testid="extraction-empty">
            This invoice has not been read yet.
          </p>
        )
      )}

      {runs.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-base font-medium">History</h3>
          <ol className="flex flex-col gap-2 text-sm" data-testid="extraction-history">
            {runs.map((run) => (
              <li key={run.id} className="flex flex-col gap-0.5 border-l-2 border-line pl-3" data-testid="extraction-run" data-status={run.status}>
                <span className="flex flex-wrap items-center gap-x-1.5">
                  <span aria-hidden="true" className="flex">
                    <StatusMark status={RUN_MARKS[run.status]} size={18} doneColor="var(--approve)" errorColor="var(--danger)" />
                  </span>
                  <span className="font-medium" data-testid="extraction-run-status">
                    {STATUS_LABELS[run.status]}
                  </span>{" "}
                  <span className="text-muted">started {formatUploadedAt(run.startedAt)}</span>
                </span>
                {run.status === "failed" && (
                  <span data-testid="extraction-run-message">{failedRunMessage(run.errorCode)}</span>
                )}
                {run.status === "running" && (
                  <span className="text-muted">
                    Still reading. A reading that has not finished after five minutes is stopped.
                  </span>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
