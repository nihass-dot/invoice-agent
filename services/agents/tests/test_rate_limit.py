"""Spec 006 rule 19: a bound on readings per minute, kept by the guard before the body is read."""

from typing import Any

import pytest
from fastapi.testclient import TestClient

from agent_service.config import ConfigError, Settings, load_settings
from agent_service.guard import MinuteLimit
from agent_service.main import create_app
from tests.conftest import TOKEN
from tests.test_guard import Recorder, good_auth, scope


def limited(most: int) -> Any:
    return create_app(Settings(token=TOKEN, provider="fake", max_per_minute=most))


@pytest.mark.anyio
async def test_one_reading_too_many_is_refused_as_quota() -> None:
    app = limited(2)
    statuses = []
    for _ in range(3):
        recorder = Recorder([b"x"])
        await app(scope([good_auth()]), recorder.receive, recorder.send)
        statuses.append(recorder.status)
    assert statuses[:2] == [422, 422]  # let through, and then refused for what is in them
    assert statuses[2] == 429
    assert recorder.receives == 0
    assert recorder.sent[1]["body"] == b'{"error": {"code": "provider_quota", "detail": "rate_limit"}}'


@pytest.mark.anyio
async def test_a_caller_without_the_secret_uses_nothing_up() -> None:
    app = limited(1)
    for _ in range(5):
        stranger = Recorder()
        await app(scope([(b"authorization", b"Bearer nope")]), stranger.receive, stranger.send)
        assert stranger.status == 401
    recorder = Recorder([b"x"])
    await app(scope([good_auth()]), recorder.receive, recorder.send)
    assert recorder.status == 422


def test_health_is_never_limited(auth: dict[str, str]) -> None:
    client = TestClient(limited(1))
    client.post("/v1/extract-invoice", headers=auth)
    assert client.post("/v1/extract-invoice", headers=auth).status_code == 429
    assert [client.get("/healthz").status_code for _ in range(5)] == [200] * 5


def test_the_minute_moves_on_and_a_refused_request_is_not_counted() -> None:
    now = [0.0]
    limit = MinuteLimit(2, lambda: now[0])
    assert limit.take()
    now[0] = 30
    assert limit.take()
    assert not limit.take()
    now[0] = 60
    assert limit.take()
    assert not limit.take()
    now[0] = 90
    assert limit.take()


def test_the_setting_has_a_default_and_bounds() -> None:
    good = {"AGENT_SERVICE_TOKEN": TOKEN, "EXTRACTION_PROVIDER": "fake"}
    assert load_settings(good).max_per_minute == 30
    assert load_settings({**good, "AGENT_MAX_PER_MINUTE": ""}).max_per_minute == 30
    assert load_settings({**good, "AGENT_MAX_PER_MINUTE": "600"}).max_per_minute == 600
    for value in ("0", "601", "-1", "1.5", "many", " 5"):
        with pytest.raises(ConfigError, match="AGENT_MAX_PER_MINUTE"):
            load_settings({**good, "AGENT_MAX_PER_MINUTE": value})
