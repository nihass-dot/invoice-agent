// Spec 007: the cleanup job's logic, kept free of I/O so it can be tested without Supabase.
// What counts as debris is decided by the database (`cleanup_candidates`); this decides the order and records the
// outcome. Order for a stale upload: its file first, then its row (ADR 0004), and the row only once the file is gone.

export type CandidateKind = "stale_upload" | "orphan_file" | "org_deleted_file";

export type Candidate = {
  kind: CandidateKind;
  orgId: string | null;
  invoiceId: string | null;
  /** The stored object (`<org id>/<invoice id>`, or a stray name); null for a stale upload with no file. */
  objectName: string | null;
};

/** What the job needs from Supabase. Implemented in repo.ts, faked in tests. */
export interface CleanupRepo {
  /** `cleanup_candidates`: debris older than the grace period. Throws on errors. */
  candidates(graceHours: number): Promise<Candidate[]>;
  /** Removes one object from the `invoices` bucket through the Storage API. True only if it was removed. */
  removeFile(objectName: string): Promise<boolean>;
  /** `cleanup_release_upload`: deletes a stale pending row whose file is gone. True only if it was deleted. */
  releaseUpload(invoiceId: string, graceHours: number): Promise<boolean>;
}

export type Outcome = "would_remove" | "removed" | "kept" | "failed";

export type ReportLine = {
  kind: CandidateKind;
  action: "remove_file" | "release_row";
  orgId: string | null;
  /** The invoice id for a row, the object name for a file. Never a link or file contents. */
  ref: string;
  outcome: Outcome;
};

export type Report = {
  apply: boolean;
  graceHours: number;
  lines: ReportLine[];
  counts: Record<Outcome, number>;
  /** False when the candidates could not be read or any step failed: the run should exit non-zero. */
  ok: boolean;
  error?: "candidates_failed";
};

export const DEFAULT_GRACE_HOURS = 24;
const MIN_REMOTE_GRACE_HOURS = 1;

/** Null when the grace period is acceptable for this Supabase URL, else the reason it is not. */
export function graceProblem(graceHours: number, supabaseUrl: string): string | null {
  if (!Number.isFinite(graceHours) || graceHours < 0) return "the grace period must be zero or more hours";
  let host = "";
  try {
    host = new URL(supabaseUrl).hostname;
  } catch {
    return "the Supabase URL is not a URL";
  }
  const local = host === "127.0.0.1" || host === "localhost";
  if (!local && graceHours < MIN_REMOTE_GRACE_HOURS) {
    return `a grace period under ${MIN_REMOTE_GRACE_HOURS} hour is allowed only against a local stack`;
  }
  return null;
}

async function attempt(step: () => Promise<boolean>): Promise<Outcome> {
  try {
    return (await step()) ? "removed" : "kept";
  } catch {
    return "failed";
  }
}

/**
 * Runs one cleanup pass. Without `apply` nothing changes: every step is reported as `would_remove`. A file that
 * cannot be removed is `failed` (or `kept` if storage had nothing to remove) and the row of a stale upload is then left
 * alone, so it keeps counting until a later run. Never throws.
 */
export async function runCleanup(
  repo: CleanupRepo,
  options: { apply: boolean; graceHours: number },
): Promise<Report> {
  const { apply, graceHours } = options;
  const lines: ReportLine[] = [];
  const counts: Record<Outcome, number> = { would_remove: 0, removed: 0, kept: 0, failed: 0 };
  const record = (line: ReportLine) => {
    lines.push(line);
    counts[line.outcome] += 1;
  };

  let candidates: Candidate[];
  try {
    candidates = await repo.candidates(graceHours);
  } catch {
    return { apply, graceHours, lines, counts, ok: false, error: "candidates_failed" };
  }

  // Files of orphans first, then stale uploads (each file before its row), in a stable order.
  const order: Record<CandidateKind, number> = { org_deleted_file: 0, orphan_file: 1, stale_upload: 2 };
  const sorted = [...candidates].sort(
    (a, b) => order[a.kind] - order[b.kind] || (a.objectName ?? a.invoiceId ?? "").localeCompare(b.objectName ?? b.invoiceId ?? ""),
  );

  for (const candidate of sorted) {
    const { kind, orgId, invoiceId, objectName } = candidate;
    let fileGone = true;

    if (objectName) {
      const outcome = apply ? await attempt(() => repo.removeFile(objectName)) : "would_remove";
      record({ kind, action: "remove_file", orgId, ref: objectName, outcome });
      fileGone = outcome === "removed";
    }

    if (kind === "stale_upload" && invoiceId) {
      let outcome: Outcome;
      if (!apply) outcome = "would_remove";
      else if (!fileGone) outcome = "kept"; // the file is still stored: the row keeps accounting for it
      else outcome = await attempt(() => repo.releaseUpload(invoiceId, graceHours));
      record({ kind, action: "release_row", orgId, ref: invoiceId, outcome });
    }
  }

  return { apply, graceHours, lines, counts, ok: counts.failed === 0 };
}

/** A value safe to print on one log line: control characters (a newline could fake a line) become `?`. */
const oneLine = (value: string) => value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "?");

/** The report as plain text lines: one per step, then a summary. Ids and object names only. */
export function formatReport(report: Report): string[] {
  const mode = report.apply ? "apply" : "dry run (pass --apply to remove)";
  const out = [`cleanup: ${mode}, grace ${report.graceHours} h`];
  for (const line of report.lines) {
    out.push(`${line.outcome}\t${line.kind}\t${line.action}\torg=${line.orgId ?? "-"}\t${oneLine(line.ref)}`);
  }
  if (report.error) out.push(`error: ${report.error}`);
  const c = report.counts;
  out.push(`summary: would_remove=${c.would_remove} removed=${c.removed} kept=${c.kept} failed=${c.failed}`);
  return out;
}
