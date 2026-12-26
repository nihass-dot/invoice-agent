/**
 * The one way app code writes a log line (CLAUDE.md: no `console.*`). It takes a fixed event name and a few short
 * fields, and writes one JSON line to stderr. A field value is kept only if it looks like an id or a code word
 * (letters, digits and `_ . : -`, at most 64 characters): a URL, a signed link, a token or free text is replaced with
 * "[dropped]", so links and tokens never reach the logs. OpenTelemetry can replace this later (issue #25).
 */
export type LogEvent = "download_link_failed" | "rate_limit_unavailable" | "rate_limited";

const SAFE = /^[A-Za-z0-9_.:-]{1,64}$/;

export function safeLogValue(value: string | number | boolean): string | number | boolean {
  if (typeof value !== "string") return Number.isFinite(value) || typeof value === "boolean" ? value : "[dropped]";
  return SAFE.test(value) ? value : "[dropped]";
}

export function logEvent(event: LogEvent, fields: Record<string, string | number | boolean> = {}): void {
  try {
    const line: Record<string, string | number | boolean> = { time: new Date().toISOString(), event };
    for (const [key, value] of Object.entries(fields)) {
      if (SAFE.test(key)) line[key] = safeLogValue(value);
    }
    process.stderr.write(`${JSON.stringify(line)}\n`);
  } catch {
    // Logging must never break the request it describes.
  }
}
