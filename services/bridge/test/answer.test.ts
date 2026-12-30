import { describe, expect, it } from "vitest";
import { agentAnswerSchema, codePoints, type AgentAnswer } from "../src/answer.ts";

/** An answer shaped like the agent's fake provider gives. */
function goodAnswer(): AgentAnswer {
  return {
    fields: {
      vendor_name: "Fake Vendor Ltd",
      invoice_number: "FAKE-ABCD1234",
      invoice_date: "2026-12-01",
      due_date: "2026-12-31",
      currency: "EUR",
      total_minor: 123456,
      tax_minor: 19706,
    },
    confidence: {
      vendor_name: 0.9,
      invoice_number: 0.9,
      invoice_date: 0.9,
      due_date: 0.8,
      currency: 0.99,
      total_minor: 0.95,
      tax_minor: 0.9,
    },
    overall_confidence: 0.9,
    problems: [],
    provenance: {
      model: "fake-model",
      prompt_version: "extract_invoice.v1",
      provider: "fake",
      input_tokens: 0,
      output_tokens: 0,
      duration_ms: 3,
      used_vision: false,
    },
  };
}

const parse = (change: (answer: ReturnType<typeof goodAnswer>) => unknown) => {
  const changed = change(goodAnswer());
  return agentAnswerSchema.safeParse(changed);
};

describe("agentAnswerSchema", () => {
  it("accepts a good answer, with every field null when nothing was found", () => {
    expect(agentAnswerSchema.safeParse(goodAnswer()).success).toBe(true);
    const empty = goodAnswer();
    empty.fields = {
      vendor_name: null,
      invoice_number: null,
      invoice_date: null,
      due_date: null,
      currency: null,
      total_minor: null,
      tax_minor: null,
    };
    empty.confidence = {};
    empty.problems = ["no_fields_found"];
    expect(agentAnswerSchema.safeParse(empty).success).toBe(true);
  });

  it.each<[string, (a: ReturnType<typeof goodAnswer>) => unknown]>([
    ["an extra top-level key", (a) => ({ ...a, approve: true })],
    ["an extra key in fields", (a) => ({ ...a, fields: { ...a.fields, approve: true } })],
    ["an extra key in provenance", (a) => ({ ...a, provenance: { ...a.provenance, secret: "x" } })],
    ["a confidence for an unknown field", (a) => ({ ...a, confidence: { ...a.confidence, mystery: 0.5 } })],
    ["a missing field key", (a) => ({ ...a, fields: { ...a.fields, tax_minor: undefined } })],
    ["a missing provenance", (a) => ({ ...a, provenance: undefined })],
    ["a string amount", (a) => ({ ...a, fields: { ...a.fields, total_minor: "123" } })],
    ["a fractional amount", (a) => ({ ...a, fields: { ...a.fields, total_minor: 1.5 } })],
    ["an amount past 10^15", (a) => ({ ...a, fields: { ...a.fields, total_minor: 1e15 + 1 } })],
    ["a tax below -10^15", (a) => ({ ...a, fields: { ...a.fields, tax_minor: -1e15 - 1 } })],
    ["a lower-case currency", (a) => ({ ...a, fields: { ...a.fields, currency: "eur" } })],
    ["a two-letter currency", (a) => ({ ...a, fields: { ...a.fields, currency: "EU" } })],
    ["an impossible date", (a) => ({ ...a, fields: { ...a.fields, invoice_date: "2026-02-30" } })],
    ["year 0000, which Postgres cannot store", (a) => ({ ...a, fields: { ...a.fields, invoice_date: "0000-01-01" } })],
    ["a date in another format", (a) => ({ ...a, fields: { ...a.fields, due_date: "01/12/2026" } })],
    ["an empty vendor", (a) => ({ ...a, fields: { ...a.fields, vendor_name: "" } })],
    ["a blank vendor", (a) => ({ ...a, fields: { ...a.fields, vendor_name: "   " } })],
    ["a vendor of 201 characters", (a) => ({ ...a, fields: { ...a.fields, vendor_name: "v".repeat(201) } })],
    ["an invoice number of 101 characters", (a) => ({ ...a, fields: { ...a.fields, invoice_number: "n".repeat(101) } })],
    ["a NUL in the vendor", (a) => ({ ...a, fields: { ...a.fields, vendor_name: "Ac\u0000me" } })],
    ["a line break in the vendor", (a) => ({ ...a, fields: { ...a.fields, vendor_name: "Ac\nme" } })],
    ["a direction override in the vendor", (a) => ({ ...a, fields: { ...a.fields, vendor_name: "Ac\u202eme" } })],
    ["a zero-width space in the vendor", (a) => ({ ...a, fields: { ...a.fields, vendor_name: "Ac\u200bme" } })],
    ["a word joiner in the number", (a) => ({ ...a, fields: { ...a.fields, invoice_number: "A\u2060B" } })],
    ["a hidden tag character", (a) => ({ ...a, fields: { ...a.fields, vendor_name: `Acme${String.fromCodePoint(0xe0041)}` } })],
    ["a lone surrogate", (a) => ({ ...a, fields: { ...a.fields, vendor_name: "Ac\ud800me" } })],
    [
      "a value without a confidence",
      (a) => ({
        ...a,
        confidence: Object.fromEntries(Object.entries(a.confidence).filter(([name]) => name !== "vendor_name")),
      }),
    ],
    ["a confidence above 1", (a) => ({ ...a, confidence: { ...a.confidence, vendor_name: 1.5 } })],
    ["a negative overall confidence", (a) => ({ ...a, overall_confidence: -0.1 })],
    ["21 problems", (a) => ({ ...a, problems: Array.from({ length: 21 }, () => "x") })],
    ["an empty problem", (a) => ({ ...a, problems: [""] })],
    ["problems past 1000 characters together", (a) => ({ ...a, problems: Array.from({ length: 11 }, () => "p".repeat(100)) })],
    ["negative tokens", (a) => ({ ...a, provenance: { ...a.provenance, input_tokens: -1 } })],
    ["tokens past 32 bits", (a) => ({ ...a, provenance: { ...a.provenance, output_tokens: 2 ** 31 } })],
    ["a blank model name", (a) => ({ ...a, provenance: { ...a.provenance, model: " " } })],
    ["a non-object", () => "nope"],
    ["null", () => null],
  ])("refuses %s", (_label, change) => {
    expect(parse(change).success).toBe(false);
  });

  it("counts length in code points, as the database does, not in UTF-16 units", () => {
    const emoji = "😀";
    expect(emoji.length).toBe(2);
    expect(codePoints(emoji)).toBe(1);
    const at = (count: number) => parse((a) => ({ ...a, fields: { ...a.fields, vendor_name: emoji.repeat(count) } }));
    expect(at(200).success).toBe(true); // 400 UTF-16 units, 200 code points
    expect(at(201).success).toBe(false);
  });

  it("accepts the limits themselves", () => {
    const edge = parse((a) => ({
      ...a,
      fields: {
        ...a.fields,
        total_minor: 1e15,
        tax_minor: -1e15,
        vendor_name: "v".repeat(200),
        invoice_number: "n".repeat(100),
        invoice_date: "2024-02-29",
      },
      problems: Array.from({ length: 10 }, () => "p".repeat(90)),
      provenance: { ...a.provenance, input_tokens: 2 ** 31 - 1 },
    }));
    expect(edge.success).toBe(true);
  });

  it("accepts accents, non-Latin names and ordinary punctuation", () => {
    expect(
      parse((a) => ({ ...a, fields: { ...a.fields, vendor_name: "Müller & Söhne GmbH", invoice_number: "発票-001" } })).success,
    ).toBe(true);
  });
});
