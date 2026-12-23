import re
from collections.abc import Mapping
from dataclasses import dataclass

MIN_TOKEN_LENGTH = 32
KNOWN_PROVIDERS = frozenset({"fake"})  # a real provider is added in T6


class ConfigError(Exception):
    """The service refuses to start with a bad configuration. Messages never contain the secret."""


@dataclass(frozen=True)
class Settings:
    token: str
    provider: str
    # Test-only: lets a PDF comment line steer the fake provider. Never on unless exactly "1".
    fake_markers: bool = False


def load_settings(env: Mapping[str, str]) -> Settings:
    token = env.get("AGENT_SERVICE_TOKEN", "")
    if token.strip() == "":
        raise ConfigError("AGENT_SERVICE_TOKEN is required")
    if len(token) < MIN_TOKEN_LENGTH:
        raise ConfigError(f"AGENT_SERVICE_TOKEN must be at least {MIN_TOKEN_LENGTH} characters")

    if token != token.strip() or not re.fullmatch(r"[\x21-\x7e]+", token):
        # HTTP strips whitespace around a header value, so such a secret could never match.
        raise ConfigError("AGENT_SERVICE_TOKEN must be printable ASCII without spaces")

    provider = env.get("EXTRACTION_PROVIDER", "fake")
    if provider not in KNOWN_PROVIDERS:
        raise ConfigError(f"EXTRACTION_PROVIDER must be one of: {', '.join(sorted(KNOWN_PROVIDERS))}")

    return Settings(token=token, provider=provider, fake_markers=env.get("EXTRACTION_FAKE_MARKERS") == "1")
