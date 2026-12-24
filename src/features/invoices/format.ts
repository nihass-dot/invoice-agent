// Display helpers for the invoice list and detail pages. Pure, so they can be tested without a browser.

/** A file size in plain units. 1 KB is 1024 bytes, matching the 4 MB (4 MiB) limit. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  // Decide the unit after rounding, so a size just under 1 MB reads "1.0 MB", never "1024.0 KB".
  const kb = (bytes / 1024).toFixed(1);
  if (Number(kb) < 1024) return `${kb} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const dateTime = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
});

/** A timestamp as "1 Mar 2026, 10:30 UTC": the same for everyone, wherever the server or browser runs. */
export function formatUploadedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "unknown time";
  return `${dateTime.format(date)} UTC`;
}

const TYPE_LABELS: Record<string, string> = {
  "application/pdf": "PDF",
  "image/png": "PNG",
  "image/jpeg": "JPEG",
};

export function contentTypeLabel(contentType: string): string {
  return TYPE_LABELS[contentType] ?? "Unknown";
}
