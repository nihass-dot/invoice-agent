import { describe, expect, it } from "vitest";
import { inspectInvoiceFile, sha256Hex } from "@/features/invoices/file";
import { textPdf } from "./pdf.ts";
import { DEMO_PLAN } from "./plan.ts";
import { formatReport, type SeedReport } from "./seed.ts";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe("the demo's files", () => {
  it("are accepted uploads, all different, and the same on every run", () => {
    const hashes = DEMO_PLAN.invoices.map(({ bytes, fileName }) => {
      expect(inspectInvoiceFile({ bytes, name: fileName })).toMatchObject({ ok: true, contentType: "application/pdf", displayName: fileName });
      return sha256Hex(bytes);
    });
    expect(new Set(hashes).size).toBe(DEMO_PLAN.invoices.length);
    expect(textPdf(["a (b) \\ c"])).toEqual(textPdf(["a (b) \\ c"]));
    expect(text(textPdf(["a (b) \\ c"]))).toContain("(a \\(b\\) \\\\ c) Tj");
  });

  it("have a table that points at every object", () => {
    for (const { bytes } of DEMO_PLAN.invoices) {
      const file = text(bytes);
      const offsets = [...file.matchAll(/^(\d{10}) 00000 n $/gm)].map((match) => Number(match[1]));
      expect(offsets).toHaveLength(5);
      offsets.forEach((offset, index) => expect(file.slice(offset)).toMatch(new RegExp(`^${index + 1} 0 obj\\n`)));
      expect(file.slice(Number(/startxref\n(\d+)/.exec(file)![1]))).toMatch(/^xref\n/);
    }
  });

  // A run takes the rules of the moment it starts, not of its upload, so only the reading can send an invoice to a person.
  it("steer the stand-in reader with a line of its own, exactly when a person should be asked", () => {
    const markers = DEMO_PLAN.invoices.map(({ fileName, bytes }) => [fileName, /^% fake:([a-z_]+)$/m.exec(text(bytes))?.[1]]);
    expect(Object.fromEntries(markers)).toEqual({
      "office-chairs.pdf": "no_vendor",
      "printer-paper.pdf": "no_vendor",
      "credit-note.pdf": "negative",
      "coffee-beans.pdf": undefined,
    });
    for (const { route, bytes } of DEMO_PLAN.invoices) expect(text(bytes).includes("% fake:")).toBe(route === "person");
  });

  it("take both ways: to a person, and approved automatically", () => {
    expect(new Set(DEMO_PLAN.invoices.map(({ route }) => route))).toEqual(new Set(["person", "automatic"]));
  });

  it("belong to invented people only", () => {
    for (const email of Object.values(DEMO_PLAN.people)) expect(email).toMatch(/@example\.com$/);
  });
});

describe("formatReport", () => {
  const report = (added: boolean): SeedReport => ({
    org: { id: "1", name: "Demo", slug: "demo-2" },
    people: [{ role: "owner", email: "demo-owner@example.com", added }],
    invoices: [{ fileName: "a.pdf", route: "person", added }],
  });

  it("says what was added and how to sign in", () => {
    const printed = formatReport(report(true)).join("\n");
    expect(printed).toContain("The demo is ready.");
    expect(printed).toContain("http://localhost:3000/sign-in?next=/demo-2");
    expect(printed).toContain("http://127.0.0.1:54324");
  });

  it("says so when there was nothing to add", () => {
    expect(formatReport(report(false))[0]).toBe("Everything was already there. Nothing was added.");
  });
});
