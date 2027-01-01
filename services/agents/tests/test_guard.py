"""The guard's reason for existing: a request without the secret is refused before its body is read, and the body-size
limit holds at its exact boundary. These call the ASGI app directly, so they can see whether `receive` was awaited."""

from collections.abc import MutableMapping
from typing import Any

import pytest

from agent_service.config import Settings
from agent_service.guard import GuardMiddleware
from agent_service.limits import MAX_BODY_BYTES
from agent_service.main import create_app
from tests.conftest import TOKEN

Message = MutableMapping[str, Any]


def scope(
    headers: list[tuple[bytes, bytes]], path: str = "/v1/extract-invoice", method: str = "POST"
) -> dict[str, Any]:
    return {
        "type": "http",
        "method": method,
        "path": path,
        "headers": headers,
        "query_string": b"",
        "http_version": "1.1",
    }


class Recorder:
    def __init__(self, chunks: list[bytes] | None = None) -> None:
        self.chunks = list(chunks or [])
        self.receives = 0
        self.sent: list[Message] = []

    async def receive(self) -> Message:
        self.receives += 1
        if self.chunks:
            body = self.chunks.pop(0)
            return {"type": "http.request", "body": body, "more_body": bool(self.chunks)}
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(self, message: Message) -> None:
        self.sent.append(message)

    @property
    def status(self) -> int:
        return int(next(m["status"] for m in self.sent if m["type"] == "http.response.start"))


def good_auth() -> tuple[bytes, bytes]:
    return (b"authorization", f"Bearer {TOKEN}".encode())


async def passthrough(scope: Any, receive: Any, send: Any) -> None:
    # Reads the whole body, like the multipart parser would, then answers 200.
    while (await receive()).get("more_body"):
        pass
    await send({"type": "http.response.start", "status": 200, "headers": []})
    await send({"type": "http.response.body", "body": b"ok"})


def guarded() -> GuardMiddleware:
    return GuardMiddleware(
        passthrough, token=TOKEN, max_body_bytes=1000, open_paths=frozenset({"/healthz"}), max_per_minute=600
    )


@pytest.mark.anyio
async def test_without_the_secret_the_body_is_never_read() -> None:
    app = create_app(Settings(token=TOKEN, provider="fake"))
    recorder = Recorder([b"x" * 65536] * 80)  # a 5 MiB upload nobody should have to receive
    await app(scope([(b"content-type", b"multipart/form-data; boundary=zz")]), recorder.receive, recorder.send)
    assert recorder.status == 401
    assert recorder.receives == 0


@pytest.mark.anyio
async def test_a_wrong_secret_never_reads_the_body_either() -> None:
    app = create_app(Settings(token=TOKEN, provider="fake"))
    recorder = Recorder([b"x" * 1000])
    await app(scope([(b"authorization", b"Bearer nope")]), recorder.receive, recorder.send)
    assert recorder.status == 401
    assert recorder.receives == 0


@pytest.mark.anyio
async def test_the_first_authorization_header_is_the_one_that_counts() -> None:
    wrong = (b"authorization", b"Bearer wrong")
    for headers, expected in (([good_auth(), wrong], 200), ([wrong, good_auth()], 401)):
        recorder = Recorder()
        await guarded()(scope(headers), recorder.receive, recorder.send)
        assert recorder.status == expected


@pytest.mark.anyio
async def test_the_scheme_is_case_insensitive_but_nothing_else_is_accepted() -> None:
    for header, expected in (
        (f"bearer {TOKEN}", 200),
        (f"BEARER {TOKEN}", 200),
        (f"Bearer  {TOKEN}", 401),
        (f"Bearer {TOKEN} ", 401),
    ):
        recorder = Recorder()
        await guarded()(scope([(b"authorization", header.encode())]), recorder.receive, recorder.send)
        assert recorder.status == expected, header


@pytest.mark.anyio
async def test_a_declared_length_at_the_limit_passes_and_one_over_is_refused_without_reading() -> None:
    at_limit = Recorder()
    await guarded()(scope([good_auth(), (b"content-length", b"1000")]), at_limit.receive, at_limit.send)
    assert at_limit.status == 200

    over = Recorder([b"x" * 1001])
    await guarded()(scope([good_auth(), (b"content-length", b"1001")]), over.receive, over.send)
    assert over.status == 413
    assert over.receives == 0  # refused from the header alone


@pytest.mark.anyio
async def test_a_streamed_body_at_the_limit_passes_and_one_byte_over_is_cut_off() -> None:
    at_limit = Recorder([b"x" * 400, b"x" * 600])
    await guarded()(scope([good_auth()]), at_limit.receive, at_limit.send)
    assert at_limit.status == 200

    over = Recorder([b"x" * 400, b"x" * 601])
    await guarded()(scope([good_auth()]), over.receive, over.send)
    assert over.status == 413


@pytest.mark.anyio
async def test_the_real_limit_is_the_file_limit_plus_a_little_framing() -> None:
    assert MAX_BODY_BYTES == 4 * 1024 * 1024 + 64 * 1024


@pytest.mark.anyio
async def test_a_content_length_that_is_not_a_plain_short_number_is_a_bad_request() -> None:
    for value in (b"abc", b"-1", b"1" * 5000, b"1e3"):
        recorder = Recorder()
        await guarded()(scope([good_auth(), (b"content-length", value)]), recorder.receive, recorder.send)
        assert recorder.status == 400, value


@pytest.mark.anyio
async def test_only_the_exact_health_path_is_open() -> None:
    for path in (
        "/healthz",
        "/healthz/",
        "//healthz",
        "/healthz/..",
        "/HEALTHZ",
        "/%68ealthz",
        "/docs",
        "/openapi.json",
    ):
        recorder = Recorder()
        await guarded()(scope([], path=path, method="GET"), recorder.receive, recorder.send)
        assert recorder.status == (200 if path == "/healthz" else 401), path
