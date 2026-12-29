import { failedRunMessage, NEEDS_REVIEW_MESSAGE, problemMessage } from "../extractions/messages";
import type { ExtractionRun } from "../extractions/service";
import type { InvoiceSummary } from "../invoices/service";

/** The part of a reading the dashboard needs. */
export type DashboardReading = Pick<
  ExtractionRun,
  "invoiceId" | "status" | "startedAt" | "errorCode" | "problems"
>;

export interface DashboardRepo {
  /** Every reading of these invoices, newest first; row level security keeps it to members. Throws on database errors. */
  listReadings(orgId: string, invoiceIds: string[]): Promise<DashboardReading[]>;
}

export type InvoiceState = "read" | "needs_review" | "failed" | "reading" | "unread";
/** What people read for each state, on every page. */
export const STATE_LABELS: Record<InvoiceState, string> = {
  read: "Read",
  needs_review: "Needs review",
  failed: "Could not be read",
  reading: "Being read",
  unread: "Not read yet",
};
export type DashboardRow = {
  id: string;
  fileName: string;
  uploadedAt: string;
  state: InvoiceState;
  /** Why a person should look at it, in plain words. Null when nothing is wrong. */
  reason: string | null;
};

/** The invoices that need a look first, then the rest, each part newest first. */
export type Dashboard = { rows: DashboardRow[]; needsLook: number };

const STALE_MS = 5 * 60_000;

/**
 * Where an invoice stands, and the reading that says so. Like the invoice page, a later failed attempt does not hide an
 * earlier result. `readings` are the invoice's own, newest first.
 */
export function standing(readings: DashboardReading[], now: Date): { state: InvoiceState; reading?: DashboardReading } {
  const newest = readings[0];
  if (!newest) return { state: "unread" };
  // The database only marks a stale run as failed when its invoice is opened (spec 003), so its age is checked here too.
  if (newest.status === "running" && now.getTime() - Date.parse(newest.startedAt) <= STALE_MS) return { state: "reading" };
  const result = readings.find((reading) => reading.status === "succeeded" || reading.status === "needs_review");
  if (result) return { state: result.status === "succeeded" ? "read" : "needs_review", reading: result };
  return { state: "failed", reading: newest };
}

/** What the dashboard shows, for one page of invoices and their readings. */
export function summarize(invoices: InvoiceSummary[], readings: DashboardReading[], now: Date): Dashboard {
  const byInvoice = new Map<string, DashboardReading[]>();
  for (const reading of [...readings].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))) {
    byInvoice.set(reading.invoiceId, [...(byInvoice.get(reading.invoiceId) ?? []), reading]);
  }

  const rows = invoices.map(({ id, fileName, uploadedAt }): DashboardRow => {
    const { state, reading } = standing(byInvoice.get(id) ?? [], now);
    let reason: string | null = null;
    if (state === "needs_review") {
      const problem = reading?.problems[0];
      reason = problem ? problemMessage(problem) : NEEDS_REVIEW_MESSAGE;
    } else if (state === "failed") {
      reason = failedRunMessage(reading?.status === "running" ? "timed_out" : (reading?.errorCode ?? null));
    }
    return { id, fileName, uploadedAt, state, reason };
  });
  const look = rows.filter((row) => row.reason !== null);
  return { rows: [...look, ...rows.filter((row) => row.reason === null)], needsLook: look.length };
}

export async function loadDashboard(
  input: { orgId: string; invoices: InvoiceSummary[]; now: Date },
  deps: { repo: DashboardRepo },
): Promise<Dashboard> {
  const ids = input.invoices.map((invoice) => invoice.id);
  const readings = ids.length === 0 ? [] : await deps.repo.listReadings(input.orgId, ids);
  return summarize(input.invoices, readings, input.now);
}
