import { createHash } from "node:crypto";

// Pure checks for an uploaded invoice file (spec 002, rules 2, 3 and 6). No framework imports and
// no database access: the service and the tests can call it with plain bytes.

/** Largest file we accept (spec 002 rule 3). */
export const MAX_INVOICE_BYTES = 4 * 1024 * 1024;

/** Longest display name we keep, counted in characters a person would count, not UTF-16 units. */
export const MAX_DISPLAY_NAME_LENGTH = 200;

export const FALLBACK_DISPLAY_NAME = "Untitled invoice";

export const ALLOWED_CONTENT_TYPES = ["application/pdf", "image/png", "image/jpeg"] as const;
export type InvoiceContentType = (typeof ALLOWED_CONTENT_TYPES)[number];

export type InspectionFailure = "empty" | "too_large" | "unsupported_type";

export type InspectionResult =
  | {
      ok: true;
      contentType: InvoiceContentType;
      sizeBytes: number;
      /** Lowercase hex, 64 characters: the shape the `invoices.content_sha256` check expects. */
      sha256: string;
      displayName: string;
    }
  | { ok: false; reason: InspectionFailure };

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value);
}

const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff]; // start of image, then any marker

/**
 * The file's type, decided by its first bytes only. The file name and the type the browser
 * reports are never consulted: both are chosen by the uploader.
 */
export function detectContentType(bytes: Uint8Array): InvoiceContentType | null {
  if (startsWith(bytes, PDF_SIGNATURE)) return "application/pdf";
  if (startsWith(bytes, PNG_SIGNATURE)) return "image/png";
  if (startsWith(bytes, JPEG_SIGNATURE)) return "image/jpeg";
  return null;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

// Control characters, characters that flip text direction (they make "invoice-gpj.exe" look like
// "invoice-exe.jpg"), and lone surrogates (which the database cannot store).
const UNWANTED_CHARACTERS = /[\p{Cc}\p{Cs}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/**
 * The name to show in the list. It is display text only: it is never part of a storage path, and
 * the UI must render it as plain text. Accepts `unknown` because it comes from form data.
 */
export function cleanDisplayName(name: unknown): string {
  if (typeof name !== "string") return FALLBACK_DISPLAY_NAME;
  const cleaned = name.replace(UNWANTED_CHARACTERS, "").trim();
  const limited = Array.from(cleaned).slice(0, MAX_DISPLAY_NAME_LENGTH).join("").trim();
  return limited === "" ? FALLBACK_DISPLAY_NAME : limited;
}

/**
 * Decides whether a file may become an invoice. Cheap checks first (empty, size), then the content
 * type, and only an accepted file is hashed.
 */
export function inspectInvoiceFile(input: { bytes: Uint8Array; name: unknown }): InspectionResult {
  const { bytes, name } = input;
  if (bytes.byteLength === 0) return { ok: false, reason: "empty" };
  if (bytes.byteLength > MAX_INVOICE_BYTES) return { ok: false, reason: "too_large" };

  const contentType = detectContentType(bytes);
  if (!contentType) return { ok: false, reason: "unsupported_type" };

  return {
    ok: true,
    contentType,
    sizeBytes: bytes.byteLength,
    sha256: sha256Hex(bytes),
    displayName: cleanDisplayName(name),
  };
}
