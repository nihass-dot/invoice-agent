from dataclasses import dataclass
from typing import Literal, Protocol

from agent_service.inspect import InspectedFile


class ProviderError(Exception):
    """The model provider could not answer. Carries only a code, never the provider's own message."""

    def __init__(self, code: Literal["provider_unavailable", "provider_quota"]) -> None:
        super().__init__(code)
        self.code: Literal["provider_unavailable", "provider_quota"] = code


@dataclass(frozen=True)
class ExtractionRequest:
    """What a provider is given. The document is a file part, never text pasted into a prompt: whatever it says,
    it cannot become part of the instructions (spec 003 rule 5)."""

    file: InspectedFile
    system_prompt: str
    user_prompt: str
    prompt_version: str


@dataclass(frozen=True)
class ProviderReply:
    """What a provider returns: the model's raw text, untrusted, plus facts about the call. It carries no structure
    on purpose: parsing and checking the text is the service's job, the same for every provider."""

    text: str
    model: str
    provider: str
    input_tokens: int
    output_tokens: int
    used_vision: bool


class ExtractionProvider(Protocol):
    """Asks a model to read the file. Must use no tools, must not retry on its own, and raises `ProviderError` (code
    only) when the model cannot be reached or its quota is used up."""

    name: str

    def extract(self, request: ExtractionRequest) -> ProviderReply: ...
