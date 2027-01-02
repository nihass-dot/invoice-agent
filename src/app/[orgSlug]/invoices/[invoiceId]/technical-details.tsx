import { formatDuration, isCorrection, latestResult } from "@/features/extractions/format";
import type { ExtractionRun } from "@/features/extractions/service";

/**
 * Facts for support and audits, closed by default because most people never need them. A <details>, so it opens
 * without JavaScript. The provider and model names come from the agent: shown as plain text.
 */
export function TechnicalDetails({ sha256, runs }: { sha256: string; runs: ExtractionRun[] }) {
  // A correction was not read by any model.
  const latest = latestResult(runs.filter((run) => !isCorrection(run)));
  const duration = latest && formatDuration(latest.durationMs);
  return (
    <details className="card text-sm" data-testid="technical-details">
      <summary className="min-h-6 cursor-pointer font-medium">Technical details</summary>
      <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-3">
        <dt className="text-muted">SHA-256</dt>
        <dd className="break-all">{sha256}</dd>
        {latest && (
          <>
            <dt className="text-muted">Latest reading</dt>
            <dd className="wrap-anywhere" data-testid="extraction-provenance">
              Read by {latest.provider ?? "unknown"} ({latest.model ?? "unknown model"}), prompt{" "}
              {latest.promptVersion ?? "unknown"}, {latest.usedVision ? "by looking at the image" : "from the file's text"},{" "}
              {latest.inputTokens ?? 0} tokens in and {latest.outputTokens ?? 0} out{duration ? `, ${duration}` : ""}.
            </dd>
          </>
        )}
      </dl>
    </details>
  );
}
