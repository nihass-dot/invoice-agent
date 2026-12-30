import { failedRunMessage, NEEDS_REVIEW_MESSAGE, problemMessage } from "../extractions/messages";
import type { ExtractionRun } from "../extractions/service";
import type { InvoiceStatus, InvoiceSummary } from "../invoices/service";

/** The part of a reading the dashboard needs. */
export type DashboardReading = Pick<
  ExtractionRun,
  "invoiceId" | "status" | "startedAt" | "errorCode" | "problems"
>;

/** Where an invoice's newest approval run stands (spec 004). */
export type InvoiceProgress = {
  invoiceId: string;
  runStatus: string;
  outcome: string | null;
  /** The run's open question to a person; null before there is one and once it is answered. */
  task: { id: string; dueAt: string; escalatedAt: string | null } | null;
};

export interface DashboardRepo {
  /** Every reading of these invoices, newest first; row level security keeps it to members. Throws on database errors. */
  listReadings(orgId: string, invoiceIds: string[]): Promise<DashboardReading[]>;
  /** The newest approval run of each of these invoices that has one. Throws on database errors. */
  listProgress(orgId: string, invoiceIds: string[]): Promise<InvoiceProgress[]>;
}

type ReadingState = "read" | "needs_review" | "failed" | "reading" | "unread";
type ApprovalState =
  | "queued"
  | "processing"
  | "awaiting_approval"
  | "overdue"
  | "approved"
  | "approved_auto"
  | "rejected"
  | "needs_attention";
export type InvoiceState = ReadingState | ApprovalState;
/** What people read for each state, on every page. */
export const STATE_LABELS: Record<InvoiceState, string> = {
  read: "Read",
  needs_review: "Needs review",
  failed: "Could not be read",
  reading: "Being read",
  unread: "Not read yet",
  queued: "Waiting to start",
  processing: "Being processed",
  awaiting_approval: "Waiting for approval",
  overdue: "Overdue",
  approved: "Approved",
  approved_auto: "Approved automatically",
  rejected: "Rejected",
  needs_attention: "Needs attention",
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
export function standing(readings: DashboardReading[], now: Date): { state: ReadingState; reading?: DashboardReading } {
  const newest = readings[0];
  if (!newest) return { state: "unread" };
  // The database only marks a stale run as failed when its invoice is opened (spec 003), so its age is checked here too.
  if (newest.status === "running" && now.getTime() - Date.parse(newest.startedAt) <= STALE_MS) return { state: "reading" };
  const result = readings.find((reading) => reading.status === "succeeded" || reading.status === "needs_review");
  if (result) return { state: result.status === "succeeded" ? "read" : "needs_review", reading: result };
  return { state: "failed", reading: newest };
}

/** Where an invoice with an approval run stands. Overdue is highlighted for owners and admins only (rule 13). */
function approvalState(
  status: Exclude<InvoiceStatus, "uploaded">,
  progress: InvoiceProgress | undefined,
  { now, seesOverdue }: Viewer,
): ApprovalState {
  if (status === "processing") return progress?.runStatus === "pending_start" ? "queued" : "processing";
  if (status === "approved") return progress?.outcome === "approved_auto" ? "approved_auto" : "approved";
  if (status !== "awaiting_approval") return status;
  const task = progress?.task;
  if (!task) return "processing"; // just decided: the workflow is carrying it out
  const overdue = task.escalatedAt !== null || now.getTime() >= Date.parse(task.dueAt);
  return overdue && seesOverdue ? "overdue" : "awaiting_approval";
}

export type Viewer = { now: Date; seesOverdue: boolean };

/** One invoice's state and, when a person should look at it, why. `readings` are its own, newest first. */
export function describeInvoice(
  status: InvoiceStatus,
  readings: DashboardReading[],
  progress: InvoiceProgress | undefined,
  viewer: Viewer,
): { state: InvoiceState; reason: string | null } {
  if (status !== "uploaded") {
    const state = approvalState(status, progress, viewer);
    if (state === "overdue") return { state, reason: "Nobody has decided on this invoice in time." };
    if (state !== "needs_attention") return { state, reason: null };
    return {
      state,
      reason:
        progress?.outcome === "expired"
          ? "Nobody decided in time, so it was neither approved nor rejected."
          : "Something went wrong while this invoice was processed.",
    };
  }
  const { state, reading } = standing(readings, viewer.now);
  if (state === "needs_review") {
    const problem = reading?.problems[0];
    return { state, reason: problem ? problemMessage(problem) : NEEDS_REVIEW_MESSAGE };
  }
  if (state === "failed") {
    return { state, reason: failedRunMessage(reading?.status === "running" ? "timed_out" : (reading?.errorCode ?? null)) };
  }
  return { state, reason: null };
}

/** What the dashboard shows, for one page of invoices, their readings and their approval runs. */
export function summarize(
  invoices: InvoiceSummary[],
  readings: DashboardReading[],
  progress: InvoiceProgress[],
  viewer: Viewer,
): Dashboard {
  const byInvoice = new Map<string, DashboardReading[]>();
  for (const reading of [...readings].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))) {
    byInvoice.set(reading.invoiceId, [...(byInvoice.get(reading.invoiceId) ?? []), reading]);
  }

  const runs = new Map(progress.map((run) => [run.invoiceId, run]));

  const rows = invoices.map(
    ({ id, fileName, uploadedAt, status }): DashboardRow => ({
      id,
      fileName,
      uploadedAt,
      ...describeInvoice(status, byInvoice.get(id) ?? [], runs.get(id), viewer),
    }),
  );
  const look = rows.filter((row) => row.reason !== null);
  return { rows: [...look, ...rows.filter((row) => row.reason === null)], needsLook: look.length };
}

export async function loadDashboard(
  input: { orgId: string; invoices: InvoiceSummary[] } & Viewer,
  deps: { repo: DashboardRepo },
): Promise<Dashboard> {
  const ids = input.invoices.map((invoice) => invoice.id);
  const routed = input.invoices.filter((invoice) => invoice.status !== "uploaded").map((invoice) => invoice.id);
  const [readings, progress] = await Promise.all([
    ids.length === 0 ? [] : deps.repo.listReadings(input.orgId, ids),
    routed.length === 0 ? [] : deps.repo.listProgress(input.orgId, routed),
  ]);
  return summarize(input.invoices, readings, progress, input);
}
