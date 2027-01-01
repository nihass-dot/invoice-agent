import { z } from "zod";
import { parseAmount } from "./format";

export const MAX_REASON = 500;
const currencies = new Set(Intl.supportedValuesOf("currency"));

/** A decision as the form sends it. `extractionId` is the reading the person was shown; empty when there was none. */
export const decisionSchema = z
  .object({
    orgId: z.uuid(),
    taskId: z.uuid("invalid_input"),
    extractionId: z.union([z.literal("").transform(() => null), z.uuid()], "invalid_input"),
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

const whole = (text: string) => (/^\d{1,4}$/.test(text.trim()) ? Number(text) : NaN);

/** The settings form: text as typed in, database units out. Issue messages are for the person. */
export const settingsSchema = z
  .object({
    enabled: z.boolean(),
    maxAmount: z.string(),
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
    const maxMinor = parseAmount(input.maxAmount, input.currency);
    if (maxMinor === null) {
      context.addIssue({ code: "custom", path: ["maxAmount"], message: "Enter an amount such as 500 or 500.50, without commas." });
      return z.NEVER;
    }
    return { enabled: input.enabled, maxMinor, currency: input.currency, minConfidence: input.minConfidence / 100, slaHours: input.slaHours };
  });

export type DecisionInput = z.infer<typeof decisionSchema>;
export type SettingsInput = z.infer<typeof settingsSchema>;
export const SETTINGS_FIELDS = ["maxAmount", "currency", "minConfidence", "slaHours"] as const;
export type SettingsField = (typeof SETTINGS_FIELDS)[number];
