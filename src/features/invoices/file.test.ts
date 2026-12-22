import { describe, expect, it } from "vitest";
import {
  MAX_DISPLAY_NAME_LENGTH,
  MAX_INVOICE_BYTES,
  cleanDisplayName,
  detectContentType,
  inspectInvoiceFile,
  downloadName,
  sha256Hex,
} from "./file";

const bytes = (...values: number[]) => Uint8Array.from(values);
const ascii = (text: string) => new TextEncoder().encode(text);

const PDF = ascii("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13);
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46);

/** A file of exactly `size` bytes that starts with a valid PDF header. */
function pdfOfSize(size: number): Uint8Array {
  const file = new Uint8Array(size);
  file.set(ascii("%PDF-"));
  return file;
}

describe("detectContentType", () => {
  it("recognises PDF, PNG and JPEG by their first bytes", () => {
    expect(detectContentType(PDF)).toBe("application/pdf");
    expect(detectContentType(PNG)).toBe("image/png");
    expect(detectContentType(JPEG)).toBe("image/jpeg");
  });

  it("accepts the other JPEG start markers used by cameras (Exif, plain, Adobe)", () => {
    for (const marker of [0xe0, 0xe1, 0xdb, 0xee]) {
      expect(detectContentType(bytes(0xff, 0xd8, 0xff, marker, 0, 0))).toBe("image/jpeg");
    }
  });

  it("rejects anything else, whatever it looks like", () => {
    expect(detectContentType(ascii("MZ\x90\x00 an .exe renamed to .pdf"))).toBeNull();
    expect(detectContentType(ascii("plain text invoice, total 100"))).toBeNull();
    expect(detectContentType(ascii("<html><body>%PDF-</body></html>"))).toBeNull();
    expect(detectContentType(ascii("GIF89a"))).toBeNull();
    expect(detectContentType(ascii("PK\x03\x04 a zip"))).toBeNull();
    expect(detectContentType(ascii("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
  });

  it("requires the signature at byte 0: leading whitespace or junk is not a PDF", () => {
    expect(detectContentType(ascii(" %PDF-1.7"))).toBeNull();
    expect(detectContentType(ascii("\n%PDF-1.7"))).toBeNull();
    expect(detectContentType(ascii("\ufeff%PDF-1.7"))).toBeNull();
  });

  it("rejects truncated signatures", () => {
    expect(detectContentType(ascii("%PDF"))).toBeNull();
    expect(detectContentType(PNG.slice(0, 7))).toBeNull();
    expect(detectContentType(bytes(0xff, 0xd8))).toBeNull();
    expect(detectContentType(new Uint8Array(0))).toBeNull();
  });

  it("does not accept a PNG signature with one wrong byte", () => {
    const almost = PNG.slice();
    almost[4] = 0x00;
    expect(detectContentType(almost)).toBeNull();
  });
});

describe("sha256Hex", () => {
  it("matches the published SHA-256 test vectors", () => {
    expect(sha256Hex(ascii("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Hex(new Uint8Array(0))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  it("is lowercase hex of exactly 64 characters, the shape the database checks", () => {
    expect(sha256Hex(PNG)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes when a single byte changes", () => {
    const changed = PDF.slice();
    changed[changed.length - 1] ^= 1;
    expect(sha256Hex(changed)).not.toBe(sha256Hex(PDF));
  });
});

describe("cleanDisplayName", () => {
  it("keeps an ordinary name as typed", () => {
    expect(cleanDisplayName("Acme invoice 2026-03.pdf")).toBe("Acme invoice 2026-03.pdf");
  });

  it("trims surrounding whitespace", () => {
    expect(cleanDisplayName("   spaced.pdf \t")).toBe("spaced.pdf");
  });

  it("removes control characters, including newlines and NUL", () => {
    expect(cleanDisplayName("in\u0000vo\nice\r\t.pdf\u007f\u009f")).toBe("invoice.pdf");
  });

  it("removes characters that reverse text direction (a name like 'invoice-fdp.exe' spoofing)", () => {
    expect(cleanDisplayName("invoice\u202egpj.exe")).toBe("invoicegpj.exe");
    expect(cleanDisplayName("a\u2066b\u2069c\u202a\u202c\u202d\u2067\u2068d")).toBe("abcd");
  });

  it("keeps path-like and markup-like names as plain text (they are never used as a path)", () => {
    expect(cleanDisplayName("../../etc/passwd")).toBe("../../etc/passwd");
    expect(cleanDisplayName("<img src=x onerror=alert(1)>.pdf")).toBe("<img src=x onerror=alert(1)>.pdf");
  });

  it("keeps unicode names and emoji, including joined emoji sequences", () => {
    expect(cleanDisplayName("Rechnung für März 発票 🧾.pdf")).toBe("Rechnung für März 発票 🧾.pdf");
    expect(cleanDisplayName("👨‍👩‍👧 family.png")).toBe("👨‍👩‍👧 family.png");
  });

  it("cuts a very long name at the limit without splitting an emoji", () => {
    const long = cleanDisplayName("a".repeat(5000));
    expect([...long]).toHaveLength(MAX_DISPLAY_NAME_LENGTH);

    const emojis = cleanDisplayName("🧾".repeat(MAX_DISPLAY_NAME_LENGTH + 50));
    expect([...emojis]).toHaveLength(MAX_DISPLAY_NAME_LENGTH);
    expect(emojis.isWellFormed()).toBe(true);
  });

  it("removes lone surrogates, which the database cannot store", () => {
    expect(cleanDisplayName("bad\ud800name\udc00.pdf")).toBe("badname.pdf");
  });

  it("falls back to a neutral name when nothing is left", () => {
    expect(cleanDisplayName("")).toBe("Untitled invoice");
    expect(cleanDisplayName("   \u0000\n\u202e ")).toBe("Untitled invoice");
  });

  it("tolerates non-string input from a tampered form", () => {
    expect(cleanDisplayName(undefined)).toBe("Untitled invoice");
    expect(cleanDisplayName(null)).toBe("Untitled invoice");
    expect(cleanDisplayName(42)).toBe("Untitled invoice");
  });
});

describe("inspectInvoiceFile", () => {
  it("accepts a valid PDF, PNG and JPEG and reports type, size, hash and name", () => {
    for (const [file, type] of [
      [PDF, "application/pdf"],
      [PNG, "image/png"],
      [JPEG, "image/jpeg"],
    ] as const) {
      const result = inspectInvoiceFile({ bytes: file, name: "scan.bin" });
      expect(result).toEqual({
        ok: true,
        contentType: type,
        sizeBytes: file.byteLength,
        sha256: sha256Hex(file),
        displayName: "scan.bin",
      });
    }
  });

  it("pins the hash of a known file (a published value, not the function under test)", () => {
    const result = inspectInvoiceFile({ bytes: ascii("%PDF-"), name: "tiny.pdf" });
    expect(result).toMatchObject({
      ok: true,
      sha256: "38523c087796e5d5dd1cf9bad1fb026781a838dd9dd2cf8af58b9f6502a46778",
    });
  });

  it("decides by content, not by name: a PDF called .txt is accepted, an .exe called .pdf is not", () => {
    expect(inspectInvoiceFile({ bytes: PDF, name: "invoice.txt" })).toMatchObject({
      ok: true,
      contentType: "application/pdf",
      displayName: "invoice.txt",
    });
    expect(inspectInvoiceFile({ bytes: ascii("MZ\x90\x00"), name: "invoice.pdf" })).toEqual({
      ok: false,
      reason: "unsupported_type",
    });
  });

  it("rejects an empty file", () => {
    expect(inspectInvoiceFile({ bytes: new Uint8Array(0), name: "empty.pdf" })).toEqual({
      ok: false,
      reason: "empty",
    });
  });

  it("accepts a file of exactly the limit and rejects one byte more", () => {
    expect(MAX_INVOICE_BYTES).toBe(4 * 1024 * 1024);
    expect(inspectInvoiceFile({ bytes: pdfOfSize(MAX_INVOICE_BYTES), name: "max.pdf" })).toMatchObject({
      ok: true,
      sizeBytes: MAX_INVOICE_BYTES,
    });
    expect(inspectInvoiceFile({ bytes: pdfOfSize(MAX_INVOICE_BYTES + 1), name: "over.pdf" })).toEqual({
      ok: false,
      reason: "too_large",
    });
  });

  it("reports an oversize file of the wrong type as too large (size is checked first, cheaply)", () => {
    expect(
      inspectInvoiceFile({ bytes: new Uint8Array(MAX_INVOICE_BYTES + 1), name: "huge.bin" }),
    ).toEqual({ ok: false, reason: "too_large" });
  });

  it("reports an empty file as empty even when its name is hostile", () => {
    expect(inspectInvoiceFile({ bytes: new Uint8Array(0), name: "../../x\u0000" })).toEqual({
      ok: false,
      reason: "empty",
    });
  });

  it("cleans the name it returns", () => {
    expect(inspectInvoiceFile({ bytes: PDF, name: "  a\u0000b\u202e.pdf " })).toMatchObject({
      ok: true,
      displayName: "ab.pdf",
    });
  });

  it("never returns the hash or type of a rejected file", () => {
    const result = inspectInvoiceFile({ bytes: ascii("not an invoice"), name: "x.pdf" });
    expect(result).toEqual({ ok: false, reason: "unsupported_type" });
    expect(Object.keys(result)).toEqual(["ok", "reason"]);
  });
});

describe("downloadName", () => {
  it("ends in the extension of the DETECTED type, whatever the uploader called the file", () => {
    expect(downloadName("evil.html", "application/pdf")).toBe("evil.pdf");
    expect(downloadName("setup.exe", "image/png")).toBe("setup.png");
    expect(downloadName("photo.JPEG", "image/jpeg")).toBe("photo.jpg");
    expect(downloadName("March supplier.pdf", "application/pdf")).toBe("March supplier.pdf");
    expect(downloadName("no extension", "application/pdf")).toBe("no extension.pdf");
    expect(downloadName("archive.tar.gz", "application/pdf")).toBe("archive.tar.pdf");
  });

  it("keeps a dot that is part of the name rather than an extension", () => {
    expect(downloadName("Invoice 12.5", "application/pdf")).toBe("Invoice 12.5.pdf");
  });

  it("removes characters that mean something to a file system, a header or a shell", () => {
    expect(downloadName('a/b\\c:d*e?f"g<h>i|j;k.pdf', "application/pdf")).toBe("abcdefghijk.pdf");
    expect(downloadName("../../etc/passwd", "application/pdf")).toBe("etcpasswd.pdf");
    expect(downloadName("...hidden", "application/pdf")).toBe("hidden.pdf");
  });

  it("keeps readable unicode, and falls back to 'invoice' when nothing is left", () => {
    expect(downloadName("Rechnung 🧾 é.pdf", "application/pdf")).toBe("Rechnung 🧾 é.pdf");
    expect(downloadName("///.pdf", "application/pdf")).toBe("invoice.pdf");
    expect(downloadName("", "image/png")).toBe("invoice.png");
  });

  it("limits the length", () => {
    const name = downloadName("x".repeat(500) + ".pdf", "application/pdf");
    expect(Array.from(name).length).toBeLessThanOrEqual(120 + ".pdf".length);
    expect(name.endsWith(".pdf")).toBe(true);
  });
});
