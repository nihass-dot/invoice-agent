from collections.abc import Mapping
from typing import Any

import pytest
from fastapi.testclient import TestClient

from agent_service.config import Settings
from agent_service.inspect import InspectedFile
from agent_service.main import create_app
from agent_service.providers.base import ExtractionProvider
from agent_service.providers.fake import FakeProvider

TOKEN = "t" * 40


class CountingProvider:
    """Wraps a provider and counts calls: the model must never be reached when auth or the file check fails."""

    def __init__(self, inner: ExtractionProvider | None = None) -> None:
        self.inner: ExtractionProvider = inner or FakeProvider()
        self.name = self.inner.name
        self.calls = 0
        self.last_file: InspectedFile | None = None

    def extract(self, file: InspectedFile) -> Mapping[str, Any]:
        self.calls += 1
        self.last_file = file
        return self.inner.extract(file)


@pytest.fixture
def provider() -> CountingProvider:
    return CountingProvider()


@pytest.fixture
def make_client() -> Any:
    def build(provider: ExtractionProvider) -> TestClient:
        # raise_server_exceptions=False: a crash must become the service's own 500 answer, as in production.
        return TestClient(create_app(Settings(token=TOKEN, provider="fake"), provider), raise_server_exceptions=False)

    return build


@pytest.fixture
def client(make_client: Any, provider: CountingProvider) -> TestClient:
    client: TestClient = make_client(provider)
    return client


@pytest.fixture
def auth() -> dict[str, str]:
    return {"Authorization": f"Bearer {TOKEN}"}


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"
