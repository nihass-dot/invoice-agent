"""Findings from the T2 review: real phone photos, hostile PDFs, text the database cannot store, errors that must not
reach the logs, and the framework's own error bodies."""

import asyncio
import io
import logging
import threading
import time
from collections.abc import Mapping
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from httpx import Response
from PIL import Image

import agent_service.main as main_module
from agent_service.config import ConfigError, Settings, load_settings
from agent_service.inspect import InspectedFile, detect_content_type
from agent_service.main import create_app
from tests.conftest import TOKEN, CountingProvider
from tests.samples import JPEG_TYPE, PDF_TYPE, PNG_TYPE, make_pdf, sha256_hex
from tests.test_answer import Failing, Scripted, good_answer

URL = "/v1/extract-invoice"


def post(client: TestClient, auth: dict[str, str], data: bytes, declared: str) -> Response:
    response: Response = client.post(
        URL,
        data={"expected_sha256": sha256_hex(data), "expected_content_type": declared, "request_id": "req-0001"},
        files={"file": ("a.bin", data, "application/octet-stream")},
        headers=auth,
    )
    return response


def make_mpo() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (64, 48)).save(out, "MPO", save_all=True, append_images=[Image.new("RGB", (32, 24))])
    return out.getvalue()


def test_a_phone_photo_with_a_multi_picture_header_is_accepted(
    client: TestClient, provider: CountingProvider, auth: dict[str, str]
) -> None:
    data = make_mpo()
    assert detect_content_type(data) == JPEG_TYPE  # the same rule as the web app
    assert Image.open(io.BytesIO(data)).format == "MPO"  # Pillow's name for it: the check must allow it
    response = post(client, auth, data, JPEG_TYPE)
    assert response.status_code == 200
    assert provider.calls == 1


def test_a_png_is_not_accepted_under_a_jpeg_signature_and_vice_versa(
    client: TestClient, provider: CountingProvider, auth: dict[str, str]
) -> None:
    out = io.BytesIO()
    Image.new("RGB", (5, 5)).save(out, "PNG")
    assert post(client, auth, b"\xff\xd8\xff" + out.getvalue(), JPEG_TYPE).status_code == 422
    assert provider.calls == 0


@pytest.mark.parametrize(
    ("data", "declared"),
    [
        (b"%PDF", PDF_TYPE),  # the signature is "%PDF-"
        (b"\xff\xd8\x00rest", JPEG_TYPE),  # a JPEG starts FF D8 FF
        (b"\x89PNG\r\n\x1a", PNG_TYPE),  # the PNG signature is 8 bytes
        (b"\x89PNG", PNG_TYPE),
    ],
)
def test_a_shortened_signature_is_not_a_file(
    client: TestClient, provider: CountingProvider, auth: dict[str, str], data: bytes, declared: str
) -> None:
    response = post(client, auth, data, declared)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "file_mismatch"
    assert provider.calls == 0


def test_a_pdf_with_a_huge_page_tree_is_refused_quickly(
    client: TestClient, provider: CountingProvider, auth: dict[str, str]
) -> None:
    data = make_pdf(1500)  # past the tightened page-tree limit, still a few tens of KB
    started = time.monotonic()
    response = post(client, auth, data, PDF_TYPE)
    assert time.monotonic() - started < 2
    assert response.status_code == 422
    assert response.json()["error"] == {"code": "file_refused", "detail": "too_many_pages"}
    assert provider.calls == 0


@pytest.mark.anyio
async def test_only_a_few_files_are_parsed_at_once(monkeypatch: pytest.MonkeyPatch) -> None:
    lock = threading.Lock()
    running = 0
    peak = 0

    def slow_inspect(data: bytes, sha: str, content_type: str) -> InspectedFile:
        nonlocal running, peak
        with lock:
            running += 1
            peak = max(peak, running)
        time.sleep(0.1)
        with lock:
            running -= 1
        return InspectedFile(data, content_type, sha, len(data), 1, None, None)

    monkeypatch.setattr(main_module, "inspect_file", slow_inspect)
    app = create_app(Settings(token=TOKEN, provider="fake"))
    data = make_pdf()
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://agent") as client:

        def one() -> Any:
            return client.post(
                URL,
                data={"expected_sha256": sha256_hex(data), "expected_content_type": PDF_TYPE, "request_id": "req-0001"},
                files={"file": ("a.pdf", data, PDF_TYPE)},
                headers={"Authorization": f"Bearer {TOKEN}"},
            )

        responses = await asyncio.gather(*(one() for _ in range(12)))
    assert all(r.status_code == 200 for r in responses)
    assert 1 <= peak <= 4


# --- the answer must be storable ------------------------------------------------------------------------------------
def call(make_client: Any, auth: dict[str, str], answer: Mapping[str, Any]) -> Response:
    data = make_pdf()
    response: Response = make_client(Scripted(answer)).post(
        URL,
        data={"expected_sha256": sha256_hex(data), "expected_content_type": PDF_TYPE, "request_id": "req-0001"},
        files={"file": ("a.pdf", data, PDF_TYPE)},
        headers=auth,
    )
    return response


def tamper(change: Any) -> dict[str, Any]:
    answer = good_answer()
    change(answer)
    return answer


UNSAFE = [
    lambda a: a["fields"].update({"vendor_name": "Acme\x00Ltd"}),  # Postgres text cannot hold NUL
    lambda a: a["fields"].update({"vendor_name": "Acme\nLtd"}),
    lambda a: a["fields"].update({"vendor_name": "Acme\u202eLtd"}),  # right-to-left override
    lambda a: a["fields"].update({"vendor_name": "Acme\u200bLtd"}),  # zero-width space
    lambda a: a["fields"].update({"vendor_name": "   "}),
    lambda a: a["fields"].update({"invoice_number": "INV\x07-1"}),
    lambda a: a.update({"problems": ["bad\x00reason"]}),
    lambda a: a["provenance"].update({"model": "m\x1bodel"}),
    lambda a: a["provenance"].update({"prompt_version": " "}),
]
OUT_OF_RANGE = [
    lambda a: a["fields"].update({"total_minor": 10**15 + 1}),
    lambda a: a["fields"].update({"total_minor": -(10**15) - 1}),
    lambda a: a["fields"].update({"tax_minor": -(10**15) - 1}),
    lambda a: a["provenance"].update({"input_tokens": 2**31}),
    lambda a: a["provenance"].update({"output_tokens": -1}),
    lambda a: a["provenance"].update({"duration_ms": -1}),
    lambda a: a["provenance"].update({"duration_ms": 2**40}),
    lambda a: a["fields"].update({"invoice_number": "n" * 101}),
    lambda a: a["fields"].update({"currency": "US"}),
    lambda a: a["fields"].update({"currency": "USDX"}),
    lambda a: a["fields"].update({"invoice_date": "20261201"}),
    lambda a: a["fields"].update({"invoice_date": "2026-W01-1"}),
    lambda a: a["fields"].update({"invoice_date": "2026-1-01"}),
    lambda a: a["fields"].update({"due_date": "\uff12\uff10\uff12\uff16-12-01"}),  # full-width digits
    lambda a: a.update({"problems": [""]}),
    lambda a: a.update({"problems": ["p" * 101]}),
    lambda a: a.update({"problems": ["p" * 100] * 11}),  # 11 x 100 plus commas is past the database's 1000
    lambda a: a["fields"].update({"total_minor": 0}) or a["confidence"].pop("total_minor"),  # zero is a value too
]


@pytest.mark.parametrize("change", UNSAFE + OUT_OF_RANGE)
def test_an_answer_the_database_could_not_store_is_an_invalid_answer(
    make_client: Any, auth: dict[str, str], change: Any
) -> None:
    response = call(make_client, auth, tamper(change))
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "invalid_answer"


def test_limits_themselves_are_fine(make_client: Any, auth: dict[str, str]) -> None:
    def edge(a: dict[str, Any]) -> None:
        a["fields"].update(
            {"total_minor": 10**15, "tax_minor": -(10**15), "invoice_number": "n" * 100, "vendor_name": "v" * 200}
        )
        a["provenance"].update({"input_tokens": 2**31 - 1, "duration_ms": 0})
        a.update({"problems": ["p" * 90] * 10})  # 10 x 90 plus 9 commas = 909 characters

    response = call(make_client, auth, tamper(edge))
    assert response.status_code == 200


def test_accents_and_non_latin_names_are_fine(make_client: Any, auth: dict[str, str]) -> None:
    answer = tamper(lambda a: a["fields"].update({"vendor_name": "Müller & Söhne GmbH", "invoice_number": "発票-001"}))
    assert call(make_client, auth, answer).status_code == 200


# --- errors never reach the logs or the caller ----------------------------------------------------------------------
def test_a_crash_never_puts_its_text_in_the_logs_and_is_not_re_raised(
    caplog: pytest.LogCaptureFixture, auth: dict[str, str]
) -> None:
    secret = "INVOICE TEXT: vendor Acme secret-key-123"
    app = create_app(Settings(token=TOKEN, provider="fake"), Failing(RuntimeError(secret)))
    client = TestClient(app)  # raise_server_exceptions=True: a re-raised crash would fail this test
    with caplog.at_level(logging.DEBUG):
        response = post(client, auth, make_pdf(), PDF_TYPE)
    assert response.status_code == 500
    assert response.json()["error"] == {"code": "internal_error", "detail": "unexpected"}
    assert secret not in caplog.text
    assert "secret-key-123" not in response.text


def test_an_unexpected_crash_while_inspecting_is_also_generic(
    monkeypatch: pytest.MonkeyPatch, auth: dict[str, str]
) -> None:
    def boom(*_: Any) -> InspectedFile:
        raise ZeroDivisionError("secret-path /srv/keys")

    monkeypatch.setattr(main_module, "inspect_file", boom)
    client = TestClient(create_app(Settings(token=TOKEN, provider="fake")))
    response = post(client, auth, make_pdf(), PDF_TYPE)
    assert response.status_code == 500
    assert "/srv/keys" not in response.text


# --- the documented contract holds for the framework's own errors ---------------------------------------------------
def test_unknown_paths_and_methods_answer_in_the_service_shape(client: TestClient, auth: dict[str, str]) -> None:
    missing = client.get("/nope", headers=auth)
    assert missing.status_code == 404
    assert missing.json() == {"error": {"code": "bad_request", "detail": "not_found"}}
    wrong_method = client.get(URL, headers=auth)
    assert wrong_method.status_code == 405
    assert wrong_method.json() == {"error": {"code": "bad_request", "detail": "method_not_allowed"}}


def test_a_broken_multipart_body_answers_in_the_service_shape(client: TestClient, auth: dict[str, str]) -> None:
    response = client.post(
        URL, content=b"not multipart at all", headers={**auth, "Content-Type": "multipart/form-data; boundary=zz"}
    )
    assert response.status_code in (400, 422)
    assert set(response.json()) == {"error"}
    assert "not multipart" not in response.text


def test_a_success_is_not_cacheable_and_carries_the_request_id(client: TestClient, auth: dict[str, str]) -> None:
    response = post(client, auth, make_pdf(), PDF_TYPE)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-request-id"] == "req-0001"


# --- configuration --------------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    "token", ["a" * 31 + " ", " " + "a" * 40, "a" * 20 + " " + "a" * 20, "é" * 40, "a" * 39 + "\n"]
)
def test_a_secret_that_http_could_never_carry_is_refused(token: str) -> None:
    with pytest.raises(ConfigError):
        load_settings({"AGENT_SERVICE_TOKEN": token})


def test_a_pdf_is_parsed_under_tight_page_tree_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    # The limits change how much a hostile page tree can cost, not what is answered, so they are checked as they apply.
    import pypdf

    import agent_service.inspect as inspect_module

    seen: dict[str, int] = {}
    real_reader: Any = pypdf.PdfReader

    class Spy(real_reader):  # type: ignore[misc]
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            config = pypdf.get_configuration()
            seen.update(
                entries=config.page_tree_maximum_entries,
                depth=config.page_tree_maximum_depth,
                page_entries=config.page_tree_maximum_page_entries,
            )
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(inspect_module, "PdfReader", Spy)
    data = make_pdf()
    inspect_module.inspect_file(data, sha256_hex(data), PDF_TYPE)
    assert seen == {"entries": 1000, "depth": 20, "page_entries": 50_000}
    # ...and only for that call: the library default is back afterwards.
    assert pypdf.get_configuration().page_tree_maximum_entries == 100_000
