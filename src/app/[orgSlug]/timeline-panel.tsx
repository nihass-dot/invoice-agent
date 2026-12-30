import { describeEntry, type TimelineEntry } from "@/features/approvals/timeline";
import { formatUploadedAt } from "@/features/invoices/format";

/** Everything that happened to an invoice since it was sent for approval, oldest first (spec 004 rule 19). */
export function TimelinePanel({ entries }: { entries: TimelineEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <section className="card flex flex-col gap-3" aria-labelledby="timeline-heading">
      <h2 id="timeline-heading" className="text-xl font-semibold">
        Timeline
      </h2>
      <ol className="flex flex-col gap-3 text-sm" data-testid="timeline">
        {entries.map((entry) => {
          const { title, lines, who } = describeEntry(entry);
          return (
            <li
              key={entry.id}
              className="flex flex-col gap-0.5 border-l-2 border-line pl-3"
              data-testid="timeline-entry"
              data-event={entry.event}
            >
              <span className="font-medium">{title}</span>
              {/* A line can hold the reason a person typed: plain text. */}
              {lines.map((line) => (
                <span key={line} className="whitespace-pre-line wrap-anywhere">
                  {line}
                </span>
              ))}
              <span className="text-muted wrap-anywhere">
                {who}, {formatUploadedAt(entry.at)}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
