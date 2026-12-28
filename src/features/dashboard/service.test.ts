import { describe, expect, it, vi } from "vitest";
import type { InvoiceSummary } from "../invoices/service";
import { loadDashboard, summarize, type DashboardReading } from "./service";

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

describe("loadDashboard", () => {
  it("asks for the readings of these invoices only, and not at all without invoices", async () => {
    const listReadings = vi.fn().mockResolvedValue([]);
    await loadDashboard({ orgId: "org", invoices: [], now }, { repo: { listReadings } });
    expect(listReadings).not.toHaveBeenCalled();
    await loadDashboard({ orgId: "org", invoices: [invoice("a")], now }, { repo: { listReadings } });
    expect(listReadings).toHaveBeenCalledExactlyOnceWith("org", ["a"]);
  });
});
