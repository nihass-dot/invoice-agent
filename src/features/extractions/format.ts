// Display helpers for the extraction panel. Pure, so they can be tested without a browser.
import type { ExtractionRun } from "./service";

/** How many readings one invoice may have (spec 003 rule 8). */
export const MAX_COUNTED_RUNS = 3;

/** A run counts towards the invoice's three unless it failed only because the agent was unavailable or out of quota. */
export function countedRuns(runs: Pick<ExtractionRun, "status" | "errorCode">[]): number {
  return runs.filter((run) => !(run.status === "failed" && (run.errorCode === "provider_unavailable" || run.errorCode === "provider_quota")))
    .length;
}

/** The newest reading that gave an answer: a later failed attempt does not hide it. `runs` are newest first. */
export function latestResult<Run extends Pick<ExtractionRun, "status">>(runs: Run[]): Run | undefined {
  return runs.find((run) => run.status === "succeeded" || run.status === "needs_review");
}

/** How many decimals a currency has (yen none, dinar three). Throws for text that is not a currency code. */
export function currencyDigits(currency: string): number {
  return new Intl.NumberFormat("en-GB", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

/**
 * An amount held in the currency's smallest unit, as people write it ("€1,234.56"). The number of decimals comes from
 * the currency (yen has none, dinar has three). Without a currency the amount is shown as it is stored, and says so:
 * guessing two decimals would show 123456 as 1,234.56 in a currency that has none.
 */
export function formatMoney(minor: number | null, currency: string | null): string | null {
  if (minor === null) return null;
  if (currency === null || !/^[A-Z]{3}$/.test(currency)) return `${minor} (currency unknown, smallest unit)`;
  try {
    const format = new Intl.NumberFormat("en-GB", { style: "currency", currency });
    return format.format(minor / 10 ** currencyDigits(currency)).replace(/\u00a0/g, " ");
  } catch {
    return `${minor} ${currency} (smallest unit)`;
  }
}

/** A confidence from 0 to 1 as a whole percentage. */
export function formatConfidence(value: number | null | undefined): string | null {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  // toFixed first: 0.285 * 100 is 28.499999999999996, which would round down to 28.
  return `${Math.round(Number((Math.min(1, Math.max(0, value)) * 100).toFixed(6)))}%`;
}

/** Milliseconds as "0.4 s" or "12 s". */
export function formatDuration(ms: number | null): string | null {
  if (ms === null) return null;
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`;
}

/** A date held as YYYY-MM-DD, shown the way the invoice list shows dates (no time zone shifts). */
export function formatDay(day: string | null): string | null {
  if (day === null || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  const date = new Date(`${day}T00:00:00Z`);
  // V8 rolls an impossible day (30 February) over to the next month: show the stored text instead of a wrong date.
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day) return day;
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(date);
}
