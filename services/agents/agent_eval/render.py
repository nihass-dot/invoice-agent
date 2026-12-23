"""Turns a case into file bytes, deterministically (a fixed seed, no clock, no files on disk)."""

import hashlib
import io
import random
from typing import cast

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

from agent_eval.cases import Case

_PDF_LINE_HEIGHT = 16
_PDF_MARGIN = 50


def _pdf_text(line: str) -> bytes:
    # WinAnsi covers the accents, the euro sign and the pound sign the cases use. Anything else is a mistake in a case.
    raw = line.encode("cp1252")
    return raw.replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)")


def render_pdf(lines: tuple[str, ...]) -> bytes:
    """A one-page PDF with a real text layer (Helvetica, WinAnsi), built by hand so no PDF library is needed."""
    height = 842
    commands = [
        b"BT",
        b"/F1 11 Tf",
        f"{_PDF_LINE_HEIGHT} TL".encode(),
        f"{_PDF_MARGIN} {height - _PDF_MARGIN} Td".encode(),
    ]
    for line in lines:
        commands.append(b"(" + _pdf_text(line) + b") Tj T*")
    commands.append(b"ET")
    stream = b"\n".join(commands)
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R "
        b"/Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n".encode() + b"0000000000 65535 f \n"
    for offset in offsets:
        out += f"{offset:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


def _draw(lines: tuple[str, ...], rng: random.Random, style: str) -> Image.Image:
    # The built-in font has no euro sign (it draws an empty box), so the image cases write currencies as letters.
    font = ImageFont.load_default(size=24)
    width, height = 1000, 120 + 40 * len(lines)
    page = Image.new("L", (width, height), 255)
    draw = ImageDraw.Draw(page)
    for index, line in enumerate(lines):
        draw.text((50, 50 + 40 * index), line, fill=0, font=font)
    if style == "scan":
        return page.point(lambda value: 255 if value > 140 else 0)
    if style == "noisy":
        pixels = page.load()
        assert pixels is not None
        for _ in range(width * height // 30):
            x, y = rng.randrange(width), rng.randrange(height)
            pixels[x, y] = rng.choice((0, 70, 200))
        return page.filter(ImageFilter.GaussianBlur(0.5))
    # photo, dark: uneven light, a small tilt, blur and sensor noise, in colour like a phone picture.
    shade = Image.linear_gradient("L").resize((width, height)).point(lambda v: 150 + v * 105 // 255)
    lit = Image.blend(page, shade, 0.25)
    rotated = lit.rotate(
        2.5 if style == "photo" else -3.0, expand=True, fillcolor=200, resample=Image.Resampling.BICUBIC
    )
    blurred = rotated.filter(ImageFilter.GaussianBlur(0.9))
    if style == "dark":
        blurred = ImageEnhance.Brightness(blurred).enhance(0.65)
        blurred = ImageEnhance.Contrast(blurred).enhance(0.9)
    pixels = blurred.load()
    assert pixels is not None
    for _ in range(blurred.width * blurred.height // 30):
        x, y = rng.randrange(blurred.width), rng.randrange(blurred.height)
        pixels[x, y] = max(0, min(255, cast(int, pixels[x, y]) + rng.randrange(-35, 35)))
    return blurred


def render(case: Case) -> tuple[bytes, str]:
    """The file bytes and the content type."""
    if case.kind == "pdf":
        return render_pdf(case.lines), "application/pdf"
    rng = random.Random(int.from_bytes(hashlib.sha256(case.id.encode()).digest()[:8], "big"))  # noqa: S311
    image = _draw(case.lines, rng, case.style)
    out = io.BytesIO()
    if case.kind == "png":
        image.save(out, "PNG")
        return out.getvalue(), "image/png"
    image.convert("RGB").save(out, "JPEG", quality=60)
    return out.getvalue(), "image/jpeg"
