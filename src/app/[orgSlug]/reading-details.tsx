import { formatConfidence, formatDay, formatMoney } from "@/features/extractions/format";
import { problemMessage, STATUS_LABELS } from "@/features/extractions/messages";
import type { ExtractionRun } from "@/features/extractions/service";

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
 * One reading: its problems, its values and how sure the reader was. All of it came from an uploaded file, so it is
 * untrusted: only ever rendered as text, and a problem word is shown through a fixed lookup, never as it is stored.
 */
export function ReadingDetails({ run }: { run: ExtractionRun }) {
  return (
    <>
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
        {FIELD_ROWS.map(([name, label]) => {
          const value = fieldValue(run, name);
          const confidence = formatConfidence(run.confidence[name]);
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
                {value !== null && confidence && <SureBar sure={run.confidence[name]} />}
              </dd>
            </div>
          );
        })}
      </dl>
      <p className="text-sm" data-testid="extraction-overall">
        Overall confidence: {formatConfidence(run.overallConfidence) ?? "unknown"}
      </p>
    </>
  );
}
