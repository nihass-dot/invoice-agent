import { z } from "zod";

export const orgIdSchema = z.uuid();
export const invoiceIdSchema = z.uuid();
export const runIdSchema = z.uuid();

/** What a run needs from the caller besides who they are. */
export const runInputSchema = z.object({ orgId: orgIdSchema, invoiceId: invoiceIdSchema });

export const FIELD_NAMES = [
  "vendor_name",
  "invoice_number",
  "invoice_date",
  "due_date",
  "currency",
  "total_minor",
  "tax_minor",
] as const;

const MAX_MINOR = 1e15;
const MAX_PROBLEMS_CHARACTERS = 1000;
const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
// The same set the agent refuses: control, format (zero-width, direction-changing, "tag"), private use, unassigned,
// lone surrogates, and line and paragraph separators. Text the database could hold but nobody should read.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}]/u;

/** Length in code points, as the database counts it. `.length` counts UTF-16 units and would reject 150 emoji. */
export const codePoints = (text: string): number => [...text].length;

const text = (max: number) =>
  z
    .string()
    .refine((value) => codePoints(value) >= 1 && codePoints(value) <= max, `1 to ${max} characters`)
    .refine((value) => value.trim() !== "" && !UNSAFE.test(value), "blank, or contains control or hidden characters");

const date = z
  .string()
  .regex(DATE)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00Z`);
    // Year 0000 is a real date to JavaScript but not to Postgres (which has no year 0).
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value) && !value.startsWith("0000");
  }, "not a real date");

const minor = z.number().int().min(-MAX_MINOR).max(MAX_MINOR);
const unit = z.number().min(0).max(1);
const count = z.number().int().min(0).max(2 ** 31 - 1);
const label = text(100);

/**
 * The agent's success answer, validated again here (ADR 0005: two layers, by design). Mirrors the Python
 * `ExtractionResult` and the database's table checks, so an answer that passes can be recorded. Unknown keys are
 * refused, not ignored.
 */
export const agentAnswerSchema = z
  .strictObject({
    fields: z.strictObject({
      vendor_name: text(200).nullable(),
      invoice_number: text(100).nullable(),
      invoice_date: date.nullable(),
      due_date: date.nullable(),
      currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
      total_minor: minor.nullable(),
      tax_minor: minor.nullable(),
    }),
    confidence: z.partialRecord(z.enum(FIELD_NAMES), unit),
    overall_confidence: unit,
    problems: z.array(label).max(20),
    provenance: z.strictObject({
      model: label,
      prompt_version: label,
      provider: label,
      input_tokens: count,
      output_tokens: count,
      duration_ms: count,
      used_vision: z.boolean(),
    }),
  })
  .superRefine((answer, context) => {
    for (const name of FIELD_NAMES) {
      if (answer.fields[name] !== null && answer.confidence[name] === undefined) {
        context.addIssue({ code: "custom", message: `${name} has a value but no confidence` });
      }
    }
    if (answer.problems.join(",").length > MAX_PROBLEMS_CHARACTERS) {
      context.addIssue({ code: "custom", message: "problems are too long together" });
    }
  });

export type AgentAnswer = z.infer<typeof agentAnswerSchema>;

/** The agent's refusal body. Only the code is used; `detail` is a fixed word and is shown to nobody. */
export const agentErrorSchema = z.object({
  error: z.object({ code: z.string().max(40), detail: z.string().max(100).optional() }),
});

/** The codes the database stores for a failed run (spec 003 T1). */
export const STORED_ERROR_CODES = [
  "file_mismatch",
  "file_refused",
  "provider_unavailable",
  "provider_quota",
  "invalid_answer",
  "timed_out",
  "internal_error",
] as const;
export type StoredErrorCode = (typeof STORED_ERROR_CODES)[number];

export const storedErrorCodeSchema = z.enum(STORED_ERROR_CODES);
