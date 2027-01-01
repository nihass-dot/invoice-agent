// A one-page PDF with lines of plain text, made by hand so that no PDF package is needed. The same lines always give the
// same bytes: that is how a second seed run finds its invoices again.

const escape = (text: string) => text.replace(/[\\()]/g, "\\$&");

/** `comments` become PDF comment lines, which a reader of the page does not see. ASCII only. */
export function textPdf(lines: string[], comments: string[] = []): Uint8Array {
  if (/[^\x20-\x7e]/.test([...lines, ...comments].join(""))) throw new Error("textPdf: ASCII text only");

  const text = `BT /F1 12 Tf 18 TL 60 780 Td ${lines.map((line) => `(${escape(line)}) Tj T*`).join("\n")} ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
  ];

  let file = `%PDF-1.4\n${comments.map((comment) => `% ${comment}\n`).join("")}`;
  const offsets = objects.map((body, index) => {
    const start = file.length;
    file += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return start;
  });
  const table = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  file += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return new TextEncoder().encode(file);
}
