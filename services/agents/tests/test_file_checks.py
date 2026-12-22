"""Spec 003 rule 4: the agent re-checks every file instead of trusting the caller (the database trusts the declared
hash and type, spec 002), and a refusal is a clear answer, never a crash or a model call."""

import io

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from PIL import Image
from pypdf import PdfWriter

from agent_service.limits import MAX_FILE_BYTES, MAX_IMAGE_PIXELS, MAX_PDF_PAGES
from tests.conftest import CountingProvider
from tests.samples import JPEG_TYPE, PDF_TYPE, PNG_TYPE, make_jpeg, make_pdf, make_png, sha256_hex

URL = "/v1/extract-invoice"


def send(client: TestClient, auth: dict[str, str], data: bytes, declared_type: str, sha: str | None = None) -> Response:
    response: Response = client.post(
        URL,
        data={
            "expected_sha256": sha or sha256_hex(data),
            "expected_content_type": declared_type,
            "request_id": "req-0001",
        },
        files={"file": ("whatever.bin", data, "application/octet-stream")},
        headers=auth,
    )
    return response


@pytest.mark.parametrize(
    ("data", "declared"),
    [(make_pdf(), PDF_TYPE), (make_png(), PNG_TYPE), (make_jpeg(), JPEG_TYPE)],
    ids=["pdf", "png", "jpeg"],
)
def test_a_valid_file_reaches_the_provider_with_its_verified_facts(
    client: TestClient, provider: CountingProvider, auth: dict[str, str], data: bytes, declared: str
) -> None:
    response = send(client, auth, data, declared)
    assert response.status_code == 200
    assert provider.calls == 1
    assert provider.last_file is not None
    assert provider.last_file.sha256 == sha256_hex(data)
    assert provider.last_file.content_type == declared
    assert provider.last_file.size == len(data)


def test_a_hash_that_does_not_match_is_file_mismatch(
    client: TestClient, provider: CountingProvider, auth: dict[str, str]
) -> None:
    response = send(client, auth, make_pdf(), PDF_TYPE, sha="0" * 64)
    assert response.status_code == 422
    assert response.json()["error"] == {"code": "file_mismatch", "detail": "hash"}
    assert provider.calls == 0


def test_a_file_of_another_type_than_declared_is_file_mismatch(
    client: TestClient, provider: CountingProvider, auth: dict[str, str]
) -> None:
    for data, declared in ((make_png(), PDF_TYPE), (make_pdf(), PNG_TYPE), (make_jpeg(), PNG_TYPE)):
        response = send(client, auth, data, declared)
        assert response.status_code == 422
        assert response.json()["error"] == {"code": "file_mismatch", "detail": "type"}
    assert provider.calls == 0


def test_bytes_that_are_no_known_type_are_file_mismatch(
    client: TestClient, provider: CountingProvider, auth: dict[str, str]
) -> None:
    # A text file declared as a PDF: the name and the declared type are the caller's claims, the bytes decide.
    response = send(client, auth, b"hello, this is not a pdf", PDF_TYPE)
    assert response.json()["error"] == {"code": "file_mismatch", "detail": "type"}
    # A signature that is not at byte 0 does not count.
    response = send(client, auth, b"\n%PDF-1.4\n", PDF_TYPE)
    assert response.json()["error"]["code"] == "file_mismatch"
    assert provider.calls == 0


def test_an_empty_file_is_refused(client: TestClient, provider: CountingProvider, auth: dict[str, str]) -> None:
    response = send(client, auth, b"", PDF_TYPE)
    assert response.status_code == 422
    assert response.json()["error"] == {"code": "file_refused", "detail": "empty"}
    assert provider.calls == 0


def test_a_file_one_byte_over_the_limit_is_refused_and_the_limit_itself_is_not(
    client: TestClient, provider: CountingProvider, auth: dict[str, str]
) -> None:
    # Valid PDF header followed by padding: the size is checked before anything parses it.
    exact = (make_pdf() + b"\n" * MAX_FILE_BYTES)[:MAX_FILE_BYTES]
    over = exact + b"\n"
    refused = send(client, auth, over, PDF_TYPE)
    assert refused.status_code == 422
    assert refused.json()["error"] == {"code": "file_refused", "detail": "too_large"}
    assert provider.calls == 0
    # Exactly at the limit passes the size check (this padded file may then fail to parse, but not as too_large).
    at_limit = send(client, auth, exact, PDF_TYPE)
    assert at_limit.json().get("error", {}).get("detail") != "too_large"


def test_a_pdf_with_too_many_pages_is_refused_and_ten_are_fine(
    client: TestClient, provider: CountingProvider, auth: dict[str, str]
) -> None:
    # The numbers are written out here on purpose: a test that reads the limit from the code cannot notice it changing.
    assert (MAX_PDF_PAGES, MAX_FILE_BYTES) == (10, 4 * 1024 * 1024)
    ok = send(client, auth, make_pdf(MAX_PDF_PAGES), PDF_TYPE)
    assert ok.status_code == 200
    calls_after_ok = provider.calls
    refused = send(client, auth, make_pdf(MAX_PDF_PAGES + 1), PDF_TYPE)
    assert refused.status_code == 422
    assert refused.json()["error"] == {"code": "file_refused", "detail": "too_many_pages"}
    assert provider.calls == calls_after_ok


def test_a_corrupt_pdf_is_refused_not_a_crash(
    client: TestClient, provider: CountingProvider, auth: dict[str, str]
) -> None:
    response = send(client, auth, b"%PDF-1.7\nthis is not a real pdf body\n", PDF_TYPE)
    assert response.status_code == 422
    assert response.json()["error"] == {"code": "file_refused", "detail": "unreadable"}
    assert provider.calls == 0


def test_an_encrypted_pdf_is_refused(client: TestClient, provider: CountingProvider, auth: dict[str, str]) -> None:
    writer = PdfWriter()
    writer.add_blank_page(width=100, height=100)
    writer.encrypt("secret", algorithm="RC4-128")
    out = io.BytesIO()
    writer.write(out)
    response = send(client, auth, out.getvalue(), PDF_TYPE)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "file_refused"
    assert provider.calls == 0


def test_an_image_over_the_pixel_limit_is_refused_and_exactly_the_limit_is_not(
    client: TestClient, provider: CountingProvider, auth: dict[str, str]
) -> None:
    assert MAX_IMAGE_PIXELS == 25_000_000
    ok = send(client, auth, make_png(5000, 5000), PNG_TYPE)  # exactly 25 megapixels
    assert ok.status_code == 200
    calls_after_ok = provider.calls
    refused = send(client, auth, make_png(5000, 5001), PNG_TYPE)
    assert refused.status_code == 422
    assert refused.json()["error"] == {"code": "file_refused", "detail": "too_many_pixels"}
    # A much bigger one (Pillow itself calls this a decompression bomb) is also a plain refusal.
    huge = send(client, auth, make_png(20000, 20000), PNG_TYPE)
    assert huge.json()["error"] == {"code": "file_refused", "detail": "too_many_pixels"}
    assert provider.calls == calls_after_ok


def test_a_truncated_image_is_refused_not_a_crash(
    client: TestClient, provider: CountingProvider, auth: dict[str, str]
) -> None:
    png = make_png()
    response = send(client, auth, png[:12], PNG_TYPE)  # signature plus a cut header
    assert response.status_code == 422
    assert response.json()["error"] == {"code": "file_refused", "detail": "unreadable"}
    jpeg = make_jpeg()
    assert send(client, auth, jpeg[:6], JPEG_TYPE).json()["error"]["code"] == "file_refused"
    assert provider.calls == 0


def test_an_image_whose_real_format_differs_from_its_signature_is_refused(
    client: TestClient, provider: CountingProvider, auth: dict[str, str]
) -> None:
    # JPEG signature on a body that Pillow reads as something else.
    out = io.BytesIO()
    Image.new("RGB", (5, 5)).save(out, "GIF")
    response = send(client, auth, b"\xff\xd8\xff" + out.getvalue(), JPEG_TYPE)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "file_refused"
    assert provider.calls == 0


def test_malformed_requests_are_bad_requests_and_never_reach_the_model(
    client: TestClient, provider: CountingProvider, auth: dict[str, str]
) -> None:
    data = make_pdf()
    good = {"expected_sha256": sha256_hex(data), "expected_content_type": PDF_TYPE, "request_id": "req-0001"}
    cases = [
        {**good, "expected_sha256": sha256_hex(data).upper()},
        {**good, "expected_sha256": "abc"},
        {**good, "expected_content_type": "image/gif"},
        {**good, "request_id": "has spaces and <markup>"},
        {k: v for k, v in good.items() if k != "request_id"},
    ]
    for fields in cases:
        response = client.post(URL, data=fields, files={"file": ("a.pdf", data, PDF_TYPE)}, headers=auth)
        assert response.status_code == 422, fields
        assert response.json()["error"]["code"] == "bad_request", fields
    # The file part missing altogether.
    response = client.post(URL, data=good, headers=auth)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "bad_request"
    assert provider.calls == 0


def test_a_bad_request_does_not_echo_what_was_sent(client: TestClient, auth: dict[str, str]) -> None:
    data = make_pdf()
    response = client.post(
        URL,
        data={
            "expected_sha256": "<script>alert(1)</script>",
            "expected_content_type": PDF_TYPE,
            "request_id": "req-0001",
        },
        files={"file": ("a.pdf", data, PDF_TYPE)},
        headers=auth,
    )
    assert "<script>" not in response.text
