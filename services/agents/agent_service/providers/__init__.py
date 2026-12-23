"""Picks the model provider named by the settings. The only place that maps a name to an implementation."""

from agent_service.config import Settings
from agent_service.providers.base import ExtractionProvider
from agent_service.providers.fake import FakeProvider
from agent_service.providers.gemini import GeminiProvider


def build_provider(settings: Settings) -> ExtractionProvider:
    if settings.provider == "fake":
        return FakeProvider(markers=settings.fake_markers)
    if settings.provider == "gemini":
        return GeminiProvider(settings.provider_api_key, settings.provider_model)
    raise ValueError("unknown provider")  # unreachable: load_settings refuses names it does not know
