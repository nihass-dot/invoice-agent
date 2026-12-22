"""Hard limits, mirrored from spec 003 rule 4 and the web app's invoice limits (spec 002)."""

MAX_FILE_BYTES = 4 * 1024 * 1024  # 4 MiB, the same as the upload limit and the storage bucket's
MAX_BODY_BYTES = MAX_FILE_BYTES + 64 * 1024  # the file plus multipart framing and the small form fields
MAX_PDF_PAGES = 10
MAX_IMAGE_PIXELS = 25_000_000  # 25 megapixels
