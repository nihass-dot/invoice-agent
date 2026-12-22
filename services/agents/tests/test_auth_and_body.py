"""Spec 003 rule 10: the service refuses a request without the shared secret, before the body is read and before
any model call. Also the size guard that runs before the multipart parser."""

from collections.abc import Iterator

from fastapi.testclient import TestClient

from tests.conftest import TOKEN, CountingProvider
from tests.samples import PDF_TYPE, make_pdf, sha256_hex

URL = "/v1/extract-invoice"


def form(data: bytes, content_type: str = PDF_TYPE) -> dict[str, str]:
    return {
        "expected_sha256": sha256_hex(data),
        "expected_content_type": content_type,
        "request_id": "req-0001",
    }


def post(client: TestClient, data: bytes, headers: dict[str, str]) -> object:
    return client.post(URL, data=form(data), files={"file": ("invoice.pdf", data, PDF_TYPE)}, headers=headers)


def test_health_needs_no_secret(client: TestClient) -> None:
    response = client.get("/healthz")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_a_valid_request_with_the_secret_succeeds(
    client: TestClient, provider: CountingProvider, auth: dict[str, str]
) -> None:
    data = make_pdf()
    response = client.post(URL, data=form(data), files={"file": ("invoice.pdf", data, PDF_TYPE)}, headers=auth)
    assert response.status_code == 200
    assert response.headers["x-request-id"] == "req-0001"
    assert provider.calls == 1


def test_no_secret_is_refused_and_the_model_is_not_called(client: TestClient, provider: CountingProvider) -> None:
    data = make_pdf()
    response = client.post(URL, data=form(data), files={"file": ("invoice.pdf", data, PDF_TYPE)})
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthorized"
    assert response.headers["www-authenticate"] == "Bearer"
    assert provider.calls == 0


def test_a_wrong_secret_is_refused_whatever_its_length(client: TestClient, provider: CountingProvider) -> None:
    data = make_pdf()
    for wrong in (TOKEN[:-1] + "x", "short", TOKEN + "x", "", " "):
        response = client.post(
            URL,
            data=form(data),
            files={"file": ("invoice.pdf", data, PDF_TYPE)},
            headers={"Authorization": f"Bearer {wrong}"},
        )
        assert response.status_code == 401, wrong
    assert provider.calls == 0


def test_another_scheme_or_a_bare_token_is_refused(client: TestClient, provider: CountingProvider) -> None:
    data = make_pdf()
    for header in (f"Basic {TOKEN}", TOKEN, f"bearer{TOKEN}"):
        response = client.post(
            URL,
            data=form(data),
            files={"file": ("invoice.pdf", data, PDF_TYPE)},
            headers={"Authorization": header},
        )
        assert response.status_code == 401, header
    assert provider.calls == 0


def test_the_refusal_does_not_reveal_the_secret_or_the_route_list(client: TestClient) -> None:
    response = client.get("/docs")
    assert response.status_code == 401
    assert TOKEN not in response.text


def test_the_interactive_docs_are_not_exposed(client: TestClient, auth: dict[str, str]) -> None:
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert client.get(path, headers=auth).status_code == 404, path


def test_an_oversized_body_is_refused_by_its_declared_length_before_parsing(
    client: TestClient, provider: CountingProvider, auth: dict[str, str]
) -> None:
    big = b"x" * (5 * 1024 * 1024)
    response = client.post(URL, content=big, headers={**auth, "Content-Type": "multipart/form-data; boundary=zz"})
    assert response.status_code == 413
    assert response.json()["error"] == {"code": "file_refused", "detail": "too_large"}
    assert provider.calls == 0


def test_an_oversized_body_without_a_declared_length_is_cut_off_while_streaming(
    client: TestClient, provider: CountingProvider, auth: dict[str, str]
) -> None:
    def chunks() -> Iterator[bytes]:
        # A well-formed multipart body whose file part is 5 MiB, sent in 64 KiB pieces with no Content-Length header,
        # so the parser really is consuming it when the limit is hit.
        yield b'--zz\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n'
        for _ in range(80):
            yield b"x" * 65536
        yield b"\r\n--zz--\r\n"

    response = client.post(URL, content=chunks(), headers={**auth, "Content-Type": "multipart/form-data; boundary=zz"})
    assert response.status_code == 413
    assert response.json()["error"]["code"] == "file_refused"
    assert provider.calls == 0


def test_a_garbled_content_length_is_a_bad_request(client: TestClient, auth: dict[str, str]) -> None:
    response = client.post(URL, content=b"x", headers={**auth, "Content-Length": "abc"})
    assert response.status_code in (400, 422)
    assert response.json()["error"]["code"] == "bad_request"
