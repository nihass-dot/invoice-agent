import { changedFields, FIELD_LABELS, FIELD_NAMES, fieldText, formatConfidence, isCorrection, readingBehind } from "@/features/extractions/format";
import { problemMessage, STATUS_LABELS } from "@/features/extractions/messages";
import type { ExtractionRun } from "@/features/extractions/service";
import { formatUploadedAt } from "@/features/invoices/format";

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
 * The values that stand for an invoice. A reading has problems and says how sure the reader was; a person's correction
 * says who made it, and what was read where that differs. All of it came from an uploaded file or a person, so it is
 * untrusted: only ever rendered as text, and a problem word is shown through a fixed lookup, never as it is stored.
 */
export function ReadingDetails({
  run,
  runs,
  correctedBy,
}: {
  run: ExtractionRun;
  /** Every reading and correction of this invoice, to find what was read before a correction. */
  runs: ExtractionRun[];
  /** Who made the correction, when `run` is one and the timeline says so. */
  correctedBy: string | null;
}) {
  const corrected = isCorrection(run);
  const original = corrected ? readingBehind(run, runs) : undefined;
  const readAs = new Map(original && changedFields(run, original).map((field) => [field.name, field.before ?? "not found"]));
  return (
    <>
      {corrected && (
        <p className="text-sm wrap-anywhere" data-testid="corrected-by">
          Corrected by a person{correctedBy && ` (${correctedBy})`} on {formatUploadedAt(run.startedAt)}.
          {!original && " Nothing could be read from the file."}
        </p>
      )}
      {run.problems.length > 0 && (
        <div role="group" aria-label="Problems found" className="rounded-md bg-carbon p-3 text-sm text-on-accent">
          <p className="font-medium">{STATUS_LABELS.needs_review}</p>
          <ul className="list-disc pl-5" data-testid="extraction-problems">
            {run.problems.map((problem, index) => (
              <li key={`${problem}-${index}`}>{problemMessage(problem)}</li>
            ))}
          </ul>
        </div>
      )}
      <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm" data-testid="extraction-fields">
        {FIELD_NAMES.map((name) => {
          const value = fieldText(run, name);
          const confidence = formatConfidence(run.confidence[name]);
          return (
            <div key={name} className="contents" data-testid={`field-${name}`}>
              <dt className="font-medium">{FIELD_LABELS[name]}</dt>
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
                {value !== null && confidence && <SureBar sure={run.confidence[name]} />}
                {readAs.has(name) && (
                  <span className="block text-muted" data-testid={`field-${name}-read-as`}>
                    Read as: {readAs.get(name)}
                  </span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      {!corrected && (
        <p className="text-sm" data-testid="extraction-overall">
          Overall confidence: {formatConfidence(run.overallConfidence) ?? "unknown"}
        </p>
      )}
    </>
  );
}
