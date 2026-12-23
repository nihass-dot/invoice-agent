import { randomBytes } from "node:crypto";

// A valid one-page PDF (431 bytes, made with pypdf) the agent's file check accepts. Real uploads in the integration
// tests must be real PDFs now, because the agent opens them.
const PDF_BASE64 =
  "JVBERi0xLjMKJeLjz9MKMSAwIG9iago8PAovUHJvZHVjZXIgKHB5cGRmKQo+PgplbmRvYmoKMiAwIG9iago8PAovVHlwZSAvUGFnZXMKL0NvdW50IDEKL0tpZHMgWyA0IDAgUiBdCj4+CmVuZG9iagozIDAgb2JqCjw8Ci9UeXBlIC9DYXRhbG9nCi9QYWdlcyAyIDAgUgo+PgplbmRvYmoKNCAwIG9iago8PAovVHlwZSAvUGFnZQovUmVzb3VyY2VzIDw8Cj4+Ci9NZWRpYUJveCBbIDAuMCAwLjAgMjAwIDIwMCBdCi9QYXJlbnQgMiAwIFIKPj4KZW5kb2JqCnhyZWYKMCA1CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAxNSAwMDAwMCBuIAowMDAwMDAwMDU0IDAwMDAwIG4gCjAwMDAwMDAxMTMgMDAwMDAgbiAKMDAwMDAwMDE2MiAwMDAwMCBuIAp0cmFpbGVyCjw8Ci9TaXplIDUKL1Jvb3QgMyAwIFIKL0luZm8gMSAwIFIKPj4Kc3RhcnR4cmVmCjI1NgolJUVPRgo=";

/** A valid PDF with unique content (a trailing comment), so its hash is never a duplicate of another upload. */
export function uniquePdf(): Uint8Array {
  const base = Buffer.from(PDF_BASE64, "base64");
  return new Uint8Array(Buffer.concat([base, Buffer.from(`\n% unique ${randomBytes(8).toString("hex")}\n`)]));
}

/** Passes the web app's check (it only looks at the first bytes) but is not a readable PDF: the agent refuses it. */
export function fakePdf(): Uint8Array {
  const bytes = new Uint8Array(randomBytes(600));
  bytes.set(new TextEncoder().encode("%PDF-1.7\n"));
  return bytes;
}
