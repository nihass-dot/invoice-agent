"""A pure ASGI middleware that runs BEFORE the multipart parser: shared-secret check, then a limit on
requests per minute, then a body-size limit.

Doing this here (and not in a FastAPI dependency) matters: FastAPI parses the request body before it resolves
dependencies, so an unauthenticated caller could otherwise make the service buffer a large upload first.
"""

import hmac
import json
import time
from collections import deque
from collections.abc import Awaitable, Callable, MutableMapping
from typing import Any

from agent_service.errors import error_body

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
ASGIApp = Callable[[Scope, Receive, Send], Awaitable[None]]


class _BodyTooLarge(Exception):
    pass


class MinuteLimit:
    """Counts in memory, so it holds for one process only. The service runs as one."""

    def __init__(self, most: int, now: Callable[[], float] = time.monotonic) -> None:
        self._most = most
        self._now = now
        self._taken: deque[float] = deque()

    def take(self) -> bool:
        """False when this minute is used up. A refused request is not counted."""
        now = self._now()
        while self._taken and now - self._taken[0] >= 60:
            self._taken.popleft()
        if len(self._taken) >= self._most:
            return False
        self._taken.append(now)
        return True


class GuardMiddleware:
    def __init__(
        self, app: ASGIApp, *, token: str, max_body_bytes: int, open_paths: frozenset[str], max_per_minute: int
    ) -> None:
        self.app = app
        self._token = token.encode()
        self._max_body_bytes = max_body_bytes
        self._open_paths = open_paths
        self._limit = MinuteLimit(max_per_minute)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["path"] in self._open_paths:
            await self.app(scope, receive, send)
            return

        headers = {key: value for key, value in reversed(scope["headers"])}  # the first header of a name wins
        if not self._authorized(headers.get(b"authorization", b"")):
            await _reply(send, 401, "unauthorized", "token", {"www-authenticate": "Bearer"})
            return

        if not self._limit.take():
            await _reply(send, 429, "provider_quota", "rate_limit", {"retry-after": "60"})
            return

        declared = headers.get(b"content-length")
        if declared is not None:
            if not declared.isdigit() or len(declared) > 12:
                await _reply(send, 400, "bad_request", "content_length")
                return
            if int(declared) > self._max_body_bytes:
                await _reply(send, 413, "file_refused", "too_large")
                return

        received = 0
        started = False
        exceeded = False

        async def counting_receive() -> Message:
            nonlocal received, exceeded
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self._max_body_bytes:
                    exceeded = True
                    raise _BodyTooLarge
            return message

        async def tracking_send(message: Message) -> None:
            nonlocal started
            if exceeded:
                # The framework may turn our exception into its own "bad body" answer; whatever it says, the real
                # reason is the size, so the first thing sent after an overflow is ours and the rest is dropped.
                if not started:
                    started = True
                    await _reply(send, 413, "file_refused", "too_large")
                return
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, counting_receive, tracking_send)
        except _BodyTooLarge:
            if not started:
                await _reply(send, 413, "file_refused", "too_large")

    def _authorized(self, header: bytes) -> bool:
        scheme, _, supplied = header.partition(b" ")
        if scheme.lower() != b"bearer":
            return False
        return hmac.compare_digest(supplied, self._token)


async def _reply(send: Send, status: int, code: str, detail: str, extra: dict[str, str] | None = None) -> None:
    body = json.dumps(error_body(code, detail)).encode()
    headers = [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]
    headers += [(key.encode(), value.encode()) for key, value in (extra or {}).items()]
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": body})
