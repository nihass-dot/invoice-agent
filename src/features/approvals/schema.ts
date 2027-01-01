import { z } from "zod";
import { parseAmount } from "./format";

export const MAX_REASON = 500;
const currencies = new Set(Intl.supportedValuesOf("currency"));

/** One task, and the reading the person was shown (empty when there was none). */
const shownTaskSchema = z.object({
  orgId: z.uuid(),
  taskId: z.uuid("invalid_input"),
  extractionId: z.union([z.literal("").transform(() => null), z.uuid()], "invalid_input"),
});

/** A decision as the form sends it. */
export const decisionSchema = shownTaskSchema
  .extend({
    decision: z.enum(["approved", "rejected"], "invalid_input"),
    // Counted in characters, as the database does. A line break is one there, and two in what a browser sends.
    reason: z
      .string("invalid_input")
      .transform((text) => text.replace(/\r\n/g, "\n").trim())
      .refine((text) => [...text].length <= MAX_REASON, "reason_too_long"),
  })
  .refine((input) => input.decision !== "rejected" || input.reason !== "", "reason_required");

export const reopenSchema = z.object({
  invoiceId: z.uuid("invalid_input"),
  reason: z
    .string("invalid_input")
    .transform((text) => text.replace(/\r\n/g, "\n").trim())
    .refine((text) => text !== "", "reason_required")
    .refine((text) => [...text].length <= MAX_REASON, "reason_too_long"),
});

export const taskRefSchema = z.object({ orgId: z.uuid(), taskId: z.uuid() });
export const orgIdSchema = z.uuid();
export const invoiceIdSchema = z.uuid();
export const pageSchema = z.coerce.number().int().min(1).max(10_000).catch(1);

const AMOUNT_HINT = "Enter an amount such as 500 or 500.50, without commas.";

const whole = (text: string) => (/^\d{1,4}$/.test(text.trim()) ? Number(text) : NaN);

/** The settings form: text as typed in, database units out. Issue messages are for the person. */
export const settingsSchema = z
  .object({
    enabled: z.boolean(),
    maxAmount: z.string(),
    dailyMaxAmount: z.string(),
    currency: z
      .string()
      .transform((text) => text.trim().toUpperCase())
      .refine((code) => currencies.has(code), "Enter a three-letter currency code, such as USD or EUR."),
    minConfidence: z
      .string()
      .transform(whole)
      .refine((percent) => percent >= 50 && percent <= 100, "Enter a whole number from 50 to 100."),
    slaHours: z
      .string()
      .transform(whole)
      .refine((hours) => hours >= 1 && hours <= 168, "Enter a whole number of hours from 1 to 168."),
  })
  .transform((input, context) => {
    const amount = (name: "maxAmount" | "dailyMaxAmount") => {
      const minor = parseAmount(input[name], input.currency);
      if (minor === null) context.addIssue({ code: "custom", path: [name], message: AMOUNT_HINT });
      return minor;
    };
    const maxMinor = amount("maxAmount");
    const dailyMaxMinor = amount("dailyMaxAmount");
    if (maxMinor === null || dailyMaxMinor === null) return z.NEVER;
    return { enabled: input.enabled, maxMinor, dailyMaxMinor, currency: input.currency, minConfidence: input.minConfidence / 100, slaHours: input.slaHours };
  });

/** One line of text, or null when it was left empty. Counted in characters, as the database does. */
const line = (max: number, tooLong: string) =>
  z
    .string()
    .transform((text) => text.trim())
    .refine((text) => [...text].length <= max, tooLong)
    .transform((text) => text || null);

const FIRST_DAY = "1990-01-01";
const lastDay = () => {
  const day = new Date();
  day.setUTCFullYear(day.getUTCFullYear() + 2);
  return day.toISOString().slice(0, 10);
};
/** The dates a reading may have too (spec 003 rule 6). As text, YYYY-MM-DD dates compare in the right order. */
const day = z
  .string()
  .transform((text) => text.trim())
  .refine(
    (text) => text === "" || (z.iso.date().safeParse(text).success && text >= FIRST_DAY && text <= lastDay()),
    "Enter a real date, from 1990 to two years from now.",
  )
  .transform((text) => text || null);

export const CORRECTION_FIELDS = ["vendorName", "invoiceNumber", "invoiceDate", "dueDate", "currency", "total", "tax"] as const;
export type CorrectionField = (typeof CORRECTION_FIELDS)[number];

/** The correction form: text as typed in, database units out. An empty field means that the invoice does not say. */
export const correctionSchema = z
  .object({
    vendorName: line(200, "Use 200 characters or fewer."),
    invoiceNumber: line(100, "Use 100 characters or fewer."),
    invoiceDate: day,
    dueDate: day,
    currency: z
      .string()
      .transform((text) => text.trim().toUpperCase())
      .refine((code) => code === "" || currencies.has(code), "Enter a three-letter currency code, such as USD or EUR.")
      .transform((code) => code || null),
    total: z.string().transform((text) => text.trim()),
    tax: z.string().transform((text) => text.trim()),
  })
  .transform((input, context) => {
    const wrong = (field: CorrectionField, message: string) => context.addIssue({ code: "custom", path: [field], message });
    const amount = (field: "total" | "tax") => {
      if (input[field] === "" || input.currency === null) return null;
      if (input[field].startsWith("-")) {
        wrong(field, field === "total" ? "A total below zero is a credit note. It cannot be approved, only rejected." : "The tax cannot be below zero.");
        return null;
      }
      const minor = parseAmount(input[field], input.currency);
      if (minor === null) wrong(field, `${AMOUNT_HINT} Use no more decimals than ${input.currency} has.`);
      return minor;
    };
    if (input.currency === null && (input.total !== "" || input.tax !== "")) wrong("currency", "Enter the currency of the amounts, such as USD or EUR.");
    const totalMinor = amount("total");
    const taxMinor = amount("tax");
    if (totalMinor !== null && taxMinor !== null && taxMinor > totalMinor) wrong("tax", "The tax cannot be more than the total.");
    if (input.invoiceDate && input.dueDate && input.dueDate < input.invoiceDate) wrong("dueDate", "The due date cannot be before the invoice date.");
    const { vendorName, invoiceNumber, invoiceDate, dueDate, currency } = input;
    return { vendorName, invoiceNumber, invoiceDate, dueDate, currency, totalMinor, taxMinor };
  });

/** Which values are corrected: the task, and the values that were on the person's screen. */
export const correctionRefSchema = shownTaskSchema;

export type CorrectionValues = z.infer<typeof correctionSchema>;
export type CorrectionInput = z.infer<typeof correctionRefSchema> & { values: CorrectionValues };
export type DecisionInput = z.infer<typeof decisionSchema>;
export type SettingsInput = z.infer<typeof settingsSchema>;
export const SETTINGS_FIELDS = ["maxAmount", "dailyMaxAmount", "currency", "minConfidence", "slaHours"] as const;
export type SettingsField = (typeof SETTINGS_FIELDS)[number];
