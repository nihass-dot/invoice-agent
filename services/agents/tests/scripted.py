"""Providers for tests: they answer with whatever text the test hands them, as a model's reply is attacker-influenced."""

import json
from collections.abc import Mapping
from typing import Any

from agent_service.inspect import InspectedFile
from agent_service.providers.base import ExtractionRequest, ProviderReply
from agent_service.providers.fake import FakeProvider
from tests.samples import PDF_TYPE, make_pdf, sha256_hex


def pdf_file() -> InspectedFile:
    data = make_pdf()
    return InspectedFile(
        data=data, content_type=PDF_TYPE, sha256=sha256_hex(data), size=len(data), pages=1, width=None, height=None
    )


def good_answer() -> dict[str, Any]:
    """The model-shaped answer the fake provider gives: fields, confidence and overall_confidence only."""
    answer: dict[str, Any] = json.loads(FakeProvider().extract(request_for(pdf_file())).text)
    return answer


def request_for(file: InspectedFile) -> ExtractionRequest:
    return ExtractionRequest(file=file, system_prompt="s", user_prompt="u", prompt_version="v")


class Scripted:
    """Returns the given reply: a dict is sent as JSON text, a string as it is."""

    name = "scripted"

    def __init__(
        self,
        answer: Mapping[str, Any] | str,
        *,
        model: str = "scripted-model",
        provider: str = "scripted",
        input_tokens: int = 10,
        output_tokens: int = 5,
        used_vision: bool = False,
    ) -> None:
        self.text = answer if isinstance(answer, str) else json.dumps(answer)
        self.model = model
        self.provider = provider
        self.input_tokens = input_tokens
        self.output_tokens = output_tokens
        self.used_vision = used_vision
        self.requests: list[ExtractionRequest] = []

    def extract(self, request: ExtractionRequest) -> ProviderReply:
        self.requests.append(request)
        return ProviderReply(
            text=self.text,
            model=self.model,
            provider=self.provider,
            input_tokens=self.input_tokens,
            output_tokens=self.output_tokens,
            used_vision=self.used_vision,
        )


class Failing:
    name = "failing"

    def __init__(self, error: Exception) -> None:
        self.error = error
        self.calls = 0

    def extract(self, request: ExtractionRequest) -> ProviderReply:
        self.calls += 1
        raise self.error
