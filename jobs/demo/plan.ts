// What the demo consists of. Everything is invented.
import { textPdf } from "./pdf.ts";

export type DemoInvoice = {
  fileName: string;
  /** Where the rules send it, once it is read. Automatic approval is on, so a person is asked only when a reading has a problem. */
  route: "person" | "automatic";
  bytes: Uint8Array;
};

export type DemoPlan = {
  orgName: string;
  people: { owner: string; approver: string; member: string };
  invoices: DemoInvoice[];
};

// The stand-in reader answers with these values whatever the file, so the pages show them too. Nothing was read from them.
// A comment line in the file (`fake:...`) makes it leave something out, which sends the invoice to a person. It listens to
// that only with EXTRACTION_FAKE_MARKERS=1.
const page = (title: string, number: string, item: string, amounts: string[]) => [
  title,
  "",
  "From: Fake Vendor Ltd (invented)",
  "To: Approval Desk Demo (invented)",
  `Number: ${number}`,
  "Date: 2026-12-01",
  "Due: 2026-12-31",
  "",
  item,
  ...amounts,
  "",
  "Demo document. The stand-in reader does not read this page.",
  "It gives a fixed answer, whatever the page says.",
];
const AMOUNTS = ["Net: EUR 1,037.50", "Tax: EUR 197.06", "Total: EUR 1,234.56"];

export const DEMO_PLAN: DemoPlan = {
  orgName: "Approval Desk Demo",
  people: { owner: "demo-owner@example.com", approver: "demo-approver@example.com", member: "demo-member@example.com" },
  invoices: [
    { fileName: "office-chairs.pdf", route: "person", bytes: textPdf(page("INVOICE", "DEMO-001", "Four office chairs", AMOUNTS), ["fake:no_vendor"]) },
    { fileName: "printer-paper.pdf", route: "person", bytes: textPdf(page("INVOICE", "DEMO-002", "Printer paper, one year", AMOUNTS), ["fake:no_vendor"]) },
    {
      fileName: "credit-note.pdf",
      route: "person",
      bytes: textPdf(page("CREDIT NOTE", "DEMO-003", "Returned: one desk lamp", ["Total: EUR -5.00"]), ["fake:negative"]),
    },
    { fileName: "coffee-beans.pdf", route: "automatic", bytes: textPdf(page("INVOICE", "DEMO-004", "Coffee beans, one year", AMOUNTS)) },
  ],
};

/** The approval settings, as typed into the settings form. The limit is just above what the stand-in reader always answers. */
export const DEMO_RULES = { enabled: true, maxAmount: "1500", dailyMaxAmount: "15000", currency: "EUR", minConfidence: "90", slaHours: "48" };
