from collections.abc import Mapping
from typing import Any, Literal, Protocol

from agent_service.inspect import InspectedFile


class ProviderError(Exception):
    """The model provider could not answer. Carries only a code, never the provider's own message."""

    def __init__(self, code: Literal["provider_unavailable", "provider_quota"]) -> None:
        super().__init__(code)
        self.code: Literal["provider_unavailable", "provider_quota"] = code


class ExtractionProvider(Protocol):
    """Turns a verified file into a raw answer. The answer is untrusted and is validated by the caller."""

    name: str

    def extract(self, file: InspectedFile) -> Mapping[str, Any]: ...
