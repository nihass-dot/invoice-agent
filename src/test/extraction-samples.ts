import type { AgentAnswer } from "@/features/extractions/schema";

/** An answer shaped like the agent's fake provider gives. */
export function goodAnswer(): AgentAnswer {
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
