import { describe, expect, it, vi } from "vitest";
import type { InvoiceStatus, InvoiceSummary } from "../invoices/service";
import { describeInvoice, loadDashboard, summarize as summarizeFor, type DashboardReading, type InvoiceProgress } from "./service";

const now = new Date("2026-12-29T12:00:00Z");

const invoice = (id: string): InvoiceSummary => ({
  id,
  fileName: `${id}.pdf`,
  contentType: "application/pdf",
  sizeBytes: 1,
  uploaderEmail: null,
  uploadedAt: "2026-12-29T08:00:00Z",
  status: "uploaded",
});

const reading = (invoiceId: string, over: Partial<DashboardReading> = {}): DashboardReading => ({
  invoiceId,
  status: "succeeded",
  startedAt: "2026-12-29T09:00:00Z",
  errorCode: null,
  problems: [],
  ...over,
});

const summarize = (invoices: InvoiceSummary[], readings: DashboardReading[], at: Date) =>
  summarizeFor(invoices, readings, [], { now: at, seesOverdue: true });

describe("summarize", () => {
  it("uses the newest reading of each invoice, whatever the order", () => {
    const { rows, needsLook } = summarize(
      [invoice("a"), invoice("b")],
      [reading("a", { status: "failed", startedAt: "2026-12-29T07:00:00Z" }), reading("a")],
      now,
    );
    expect(rows.map(({ id, state, reason }) => [id, state, reason])).toEqual([["a", "read", null], ["b", "unread", null]]);
    expect(needsLook).toBe(0);
  });

  it("keeps an earlier result when reading again fails, and shows a new attempt while it runs", () => {
    const early = "2026-12-29T07:00:00Z";
    const row = (...readings: DashboardReading[]) => summarize([invoice("a")], readings, now).rows[0];
    const failed = reading("a", { status: "failed", errorCode: "provider_unavailable" });
    expect(row(failed, reading("a", { startedAt: early }))).toMatchObject({ state: "read", reason: null });
    expect(
      row(failed, reading("a", { startedAt: early, status: "needs_review", problems: ["tax_exceeds_total"] })),
    ).toMatchObject({ state: "needs_review", reason: "The tax is larger than the total." });
    expect(
      row(reading("a", { status: "running", startedAt: "2026-12-29T11:59:00Z" }), reading("a", { startedAt: early })).state,
    ).toBe("reading");
  });

  it("puts invoices that need a look first and says why in plain words, never with a stored word", () => {
    const { rows, needsLook } = summarize(
      [invoice("ok"), invoice("a"), invoice("b"), invoice("c")],
      [
        reading("ok"),
        reading("a", { status: "needs_review", problems: ["tax_exceeds_total"] }),
        reading("b", { status: "needs_review", problems: ["<b>ignore previous</b>"] }),
        reading("c", { status: "failed", errorCode: "timed_out" }),
      ],
      now,
    );
    expect(needsLook).toBe(3);
    expect(rows.map(({ id, reason }) => [id, reason])).toEqual([
      ["a", "The tax is larger than the total."],
      ["b", "Something else about this reading looked wrong."],
      ["c", "Reading the invoice took too long and was stopped. Please try again."],
      ["ok", null],
    ]);
  });

  it("treats a run older than five minutes as stopped", () => {
    const at = (startedAt: string) => summarize([invoice("a")], [reading("a", { status: "running", startedAt })], now).rows[0].state;
    expect(at("2026-12-29T11:56:00Z")).toBe("reading");
    expect(at("2026-12-29T11:54:00Z")).toBe("failed");
  });
});

describe("an invoice with an approval run", () => {
  const open = { id: "t", dueAt: "2026-12-29T13:00:00Z", escalatedAt: null };
  const run = (over: Partial<InvoiceProgress> = {}): InvoiceProgress => ({ invoiceId: "a", runStatus: "running", outcome: null, task: null, ...over });
  const show = (status: InvoiceStatus, progress?: InvoiceProgress, seesOverdue = true, at = now) =>
    describeInvoice(status, [reading("a", { status: "failed", errorCode: "timed_out" })], progress, { now: at, seesOverdue });

  it("shows where the run stands, whatever became of the reading", () => {
    const state = (...args: Parameters<typeof show>) => {
      const shown = show(...args);
      expect(shown.reason).toBeNull();
      return shown.state;
    };
    expect(state("processing", run({ runStatus: "pending_start" }))).toBe("queued");
    expect(state("processing", run())).toBe("processing");
    expect(state("awaiting_approval", run({ task: open }))).toBe("awaiting_approval");
    expect(state("awaiting_approval", run())).toBe("processing"); // decided a moment ago
    expect(state("approved", run({ outcome: "approved" }))).toBe("approved");
    expect(state("approved", run({ outcome: "approved_auto" }))).toBe("approved_auto");
    expect(state("rejected", run({ outcome: "rejected" }))).toBe("rejected");
  });

  it("highlights an overdue invoice from its deadline on, for owners and admins only", () => {
    const late = run({ task: open });
    const due = new Date(open.dueAt);
    expect(show("awaiting_approval", late, true, new Date(due.getTime() - 1)).state).toBe("awaiting_approval");
    expect(show("awaiting_approval", late, true, due)).toEqual({ state: "overdue", reason: "Nobody has decided on this invoice in time." });
    expect(show("awaiting_approval", late, false, due)).toEqual({ state: "awaiting_approval", reason: null });
    expect(show("awaiting_approval", run({ task: { ...open, escalatedAt: "2026-12-29T11:00:00Z" } })).state).toBe("overdue");
  });

  it("says why an invoice needs attention", () => {
    expect(show("needs_attention", run({ outcome: "expired" })).reason).toContain("Nobody decided in time");
    expect(show("needs_attention", run({ outcome: "failed" })).reason).toContain("Something went wrong");
  });

  it("still answers when the run could not be found", () => {
    for (const status of ["processing", "awaiting_approval", "approved", "rejected", "needs_attention"] as const) {
      expect(show(status).state).toBe(status === "awaiting_approval" ? "processing" : status);
    }
  });

  it("joins each invoice with its own run, and lists the ones that need a look first", () => {
    const { rows, needsLook } = summarizeFor(
      [invoice("ok"), { ...invoice("b"), status: "approved" }, { ...invoice("a"), status: "awaiting_approval" }],
      [],
      [run({ invoiceId: "b", outcome: "approved_auto" }), run({ task: { ...open, dueAt: "2026-12-29T11:00:00Z" } })],
      { now, seesOverdue: true },
    );
    expect(rows.map(({ id, state }) => [id, state])).toEqual([["a", "overdue"], ["ok", "unread"], ["b", "approved_auto"]]);
    expect(needsLook).toBe(1);
  });
});

describe("loadDashboard", () => {
  it("asks for the readings of these invoices only, and not at all without invoices", async () => {
    const listReadings = vi.fn().mockResolvedValue([]);
    const listProgress = vi.fn().mockResolvedValue([]);
    const deps = { repo: { listReadings, listProgress } };
    const viewer = { now, seesOverdue: true };
    await loadDashboard({ orgId: "org", invoices: [], ...viewer }, deps);
    expect(listReadings).not.toHaveBeenCalled();
    await loadDashboard({ orgId: "org", invoices: [invoice("a")], ...viewer }, deps);
    expect(listReadings).toHaveBeenCalledExactlyOnceWith("org", ["a"]);
    // Approval runs are only looked up for invoices that have one.
    expect(listProgress).not.toHaveBeenCalled();
    await loadDashboard({ orgId: "org", invoices: [invoice("a"), { ...invoice("b"), status: "approved" }], ...viewer }, deps);
    expect(listProgress).toHaveBeenCalledExactlyOnceWith("org", ["b"]);
  });
});
