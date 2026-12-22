"""Re-checks a file instead of trusting the caller (spec 003 rule 4). Pure functions on bytes."""

import hashlib
import io
from dataclasses import dataclass

from PIL import Image, UnidentifiedImageError
from pypdf import PdfReader, apply_configuration
from pypdf.errors import LimitReachedError

from agent_service.errors import AgentError
from agent_service.limits import MAX_FILE_BYTES, MAX_IMAGE_PIXELS, MAX_PDF_PAGES

PDF = "application/pdf"
PNG = "image/png"
JPEG = "image/jpeg"
ALLOWED_TYPES = (PDF, PNG, JPEG)

_PDF_SIGNATURE = b"%PDF-"
_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
_JPEG_SIGNATURE = b"\xff\xd8\xff"
# Pillow names a JPEG with a multi-picture header "MPO": many phone photos (depth, HDR, portrait) have one.
_PIL_FORMATS = {PNG: {"PNG"}, JPEG: {"JPEG", "MPO"}}

# A real invoice has a handful of pages. These tighten pypdf's own limits (100k tree entries) so a hostile page tree
# is refused after a few milliseconds instead of seconds of CPU and hundreds of MB. Applied per call (a context
# variable), so it is safe in worker threads.
_MAX_PAGE_TREE_ENTRIES = 1000
_MAX_PAGE_TREE_DEPTH = 20
_MAX_PAGE_ENTRIES = 50_000


@dataclass(frozen=True)
class InspectedFile:
    data: bytes
    content_type: str
    sha256: str
    size: int
    pages: int | None  # PDFs only
    width: int | None  # images only
    height: int | None


def detect_content_type(data: bytes) -> str | None:
    """The type from the first bytes only, the same rule as the web app's own check (spec 002)."""
    if data.startswith(_PDF_SIGNATURE):
        return PDF
    if data.startswith(_PNG_SIGNATURE):
        return PNG
    if data.startswith(_JPEG_SIGNATURE):
        return JPEG
    return None


def _refuse(detail: str) -> AgentError:
    return AgentError("file_refused", detail, 422)


def _count_pdf_pages(data: bytes) -> int:
    try:
        with apply_configuration(
            page_tree_maximum_entries=_MAX_PAGE_TREE_ENTRIES,
            page_tree_maximum_depth=_MAX_PAGE_TREE_DEPTH,
            page_tree_maximum_page_entries=_MAX_PAGE_ENTRIES,
        ):
            reader = PdfReader(io.BytesIO(data), strict=False)
            if reader.is_encrypted:
                # Also refuses PDFs that open without a password (owner-password-only): decrypting needs an extra
                # dependency, and invoices that matter arrive as plain files. Spec 003 rule 4 says so.
                raise _refuse("encrypted")
            return len(reader.pages)
    except AgentError:
        raise
    except LimitReachedError:
        raise _refuse("too_many_pages") from None
    except Exception:
        # A damaged or hostile PDF can fail in many ways inside the parser; all of them are "unreadable".
        raise _refuse("unreadable") from None


def _image_size(data: bytes, content_type: str) -> tuple[int, int]:
    try:
        # Reads the header only: the image is never decoded (never .load()), so its pixel count costs nothing here.
        with Image.open(io.BytesIO(data)) as image:
            if image.format not in _PIL_FORMATS[content_type]:
                raise _refuse("unreadable")
            return image.size
    except AgentError:
        raise
    except Image.DecompressionBombError:
        raise _refuse("too_many_pixels") from None
    except (UnidentifiedImageError, Exception):
        raise _refuse("unreadable") from None


def inspect_file(data: bytes, expected_sha256: str, expected_content_type: str) -> InspectedFile:
    """Raises AgentError (file_refused or file_mismatch) unless the bytes are exactly the file the caller described."""
    if len(data) == 0:
        raise _refuse("empty")
    if len(data) > MAX_FILE_BYTES:
        raise _refuse("too_large")

    detected = detect_content_type(data)
    if detected is None or detected != expected_content_type:
        raise AgentError("file_mismatch", "type", 422)

    digest = hashlib.sha256(data).hexdigest()
    if digest != expected_sha256:
        raise AgentError("file_mismatch", "hash", 422)

    if detected == PDF:
        pages = _count_pdf_pages(data)
        if pages > MAX_PDF_PAGES:
            raise _refuse("too_many_pages")
        return InspectedFile(data, detected, digest, len(data), pages, None, None)

    width, height = _image_size(data, detected)
    if width * height > MAX_IMAGE_PIXELS:
        raise _refuse("too_many_pixels")
    return InspectedFile(data, detected, digest, len(data), None, width, height)
