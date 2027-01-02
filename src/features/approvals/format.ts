// Pure helpers for the approval pages: amounts as people type them, and where a task stands on its clock.
import { currencyDigits } from "@/features/extractions/format";

/** The most the database takes, in the smallest unit. */
const MAX_MINOR = 1_000_000_000_000_000;

/**
 * An amount as typed ("500", "500.50") in the currency's smallest unit, or null when it is not one. Worked out on the
 * text, because 1.15 * 100 is not 115 in floating point. No thousands separators: "1,500" is 1.5 to half of Europe.
 */
export function parseAmount(text: string, currency: string): number | null {
  const match = /^(\d{1,16})(?:\.(\d+))?$/.exec(text.trim());
  if (!match) return null;
  const [, whole, fraction = ""] = match;
  const digits = currencyDigits(currency);
  if (fraction.length > digits) return null;
  const minor = Number(whole + fraction.padEnd(digits, "0"));
  return minor <= MAX_MINOR ? minor : null;
}

/** The reverse, for the form: 50050 in USD is "500.50". */
export function amountText(minor: number, currency: string): string {
  if (minor < 0) return `-${amountText(-minor, currency)}`; // a credit note, as it was read
  const digits = currencyDigits(currency);
  if (digits === 0) return String(minor);
  const text = String(minor).padStart(digits + 1, "0");
  return `${text.slice(0, -digits)}.${text.slice(-digits)}`;
}

export type Urgency = "overdue" | "due_soon" | "waiting";
export const URGENCY_LABELS: Record<Urgency, string> = { overdue: "Overdue", due_soon: "Due soon", waiting: "Waiting" };

/** Rule 13: due soon from half of the time on, overdue from the deadline on. */
export function urgency(task: { createdAt: string; dueAt: string; escalatedAt: string | null }, now: Date): Urgency {
  const created = Date.parse(task.createdAt);
  const due = Date.parse(task.dueAt);
  if (task.escalatedAt !== null || now.getTime() >= due) return "overdue";
  return now.getTime() >= created + (due - created) / 2 ? "due_soon" : "waiting";
}
