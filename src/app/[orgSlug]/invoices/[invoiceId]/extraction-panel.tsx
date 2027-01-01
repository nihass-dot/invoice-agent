import { correctedBy, type TimelineEntry } from "@/features/approvals/timeline";
import { changedFields, countedRuns, isCorrection, latestResult, MAX_COUNTED_RUNS } from "@/features/extractions/format";
import { failedRunMessage, STATUS_LABELS } from "@/features/extractions/messages";
import type { ExtractionRun } from "@/features/extractions/service";
import { formatUploadedAt } from "@/features/invoices/format";
import StatusMark from "@/vendor/react-bits/StatusMark";
import { ReadingDetails } from "../../reading-details";
import { ReadingRequestForm } from "./reading-request-form";

const RUN_MARKS = { running: "running", succeeded: "done", needs_review: "pending", failed: "failed" } as const;

/**
 * What the agent read from the invoice, with how sure it was. Everything in a run came
 * from the content of an uploaded file, so it is untrusted: it is only ever rendered as text, and a stored problem word
 * is shown through a fixed lookup, never as it is stored.
 */
export function ExtractionPanel({
  orgSlug,
  invoiceId,
  runs,
  timeline,
  hasApproval,
  processing,
  waiting,
}: {
  orgSlug: string;
  invoiceId: string;
  /** Newest first. */
  runs: ExtractionRun[];
  /** Names who made a correction. */
  timeline: TimelineEntry[];
  /** False only for an invoice uploaded before uploads started an approval: nothing reads it any more. */
  hasApproval: boolean;
  /** The workflow has yet to read it, or is at it. */
  processing: boolean;
  /** A person's decision is waited for, so another reading can be asked for. */
  waiting: boolean;
}) {
  const latest = latestResult(runs);
  const corrected = latest !== undefined && isCorrection(latest);
  const used = countedRuns(runs);

  return (
    <section className="card copies mr-3.5 flex flex-col gap-4" aria-labelledby="extraction-heading" data-testid="extraction-panel">
      <h2 id="extraction-heading" className="text-xl font-semibold tracking-tight">
        Extraction
      </h2>
      <p className="text-sm text-muted">
        An AI reads the invoice and fills in the details below. It can be wrong: check them against the original.
      </p>
      {hasApproval ? (
        <ReadingRequestForm orgSlug={orgSlug} invoiceId={invoiceId} open={waiting && !corrected} />
      ) : (
        <p className="text-sm" data-testid="no-approval">
          This invoice was uploaded before invoices were read and sent for approval automatically. To have that done, an owner
          or admin can delete it and upload it again.
        </p>
      )}
      <p className="text-xs text-muted" data-testid="extraction-count">
        {Math.min(used, MAX_COUNTED_RUNS)} of {MAX_COUNTED_RUNS} readings used for this invoice.
      </p>

      {latest ? (
        <div className="flex flex-col gap-3" data-testid="extraction-result">
          <h3 className="text-base font-medium">
            {corrected ? "Corrected details" : "Latest reading"}{" "}
            <span className="text-sm font-normal text-muted">
              ({formatUploadedAt(latest.finishedAt ?? latest.startedAt)})
            </span>
          </h3>
          <ReadingDetails run={latest} runs={runs} correctedBy={correctedBy(timeline, latest.id)} />
        </div>
      ) : (
        runs.length === 0 && (
          <p className="text-sm" data-testid="extraction-empty">
            This invoice has not been read yet.{processing && " Reading starts by itself: reload the page in a minute."}
          </p>
        )
      )}

      {runs.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-base font-medium">History</h3>
          <ol className="flex flex-col gap-2 text-sm" data-testid="extraction-history">
            {runs.map((run) => isCorrection(run) ? (
              <Correction key={run.id} run={run} before={runs.find(({ id }) => id === run.correctedFrom)} by={correctedBy(timeline, run.id)} />
            ) : (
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

/** A correction among the readings: who made it, and each value it replaced. */
function Correction({ run, before, by }: { run: ExtractionRun; before: ExtractionRun | undefined; by: string | null }) {
  return (
    <li className="flex flex-col gap-0.5 border-l-2 border-line pl-3" data-testid="extraction-correction">
      <span className="wrap-anywhere">
        <span className="font-medium">Corrected by a person</span>{" "}
        <span className="text-muted">
          {by && `${by}, `}
          {formatUploadedAt(run.startedAt)}
        </span>
      </span>
      {changedFields(run, before).map((field) => (
        <span key={field.name} className="break-all">
          {field.label}: {field.before ?? "not found"} changed to {field.after ?? "not stated"}
        </span>
      ))}
    </li>
  );
}
