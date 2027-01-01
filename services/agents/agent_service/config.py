import re
from collections.abc import Mapping
from dataclasses import dataclass, field

MIN_TOKEN_LENGTH = 32
KNOWN_PROVIDERS = frozenset({"fake", "gemini"})
MAX_API_KEY_LENGTH = 200
DEFAULT_MAX_PER_MINUTE = 30
HIGHEST_MAX_PER_MINUTE = 600
DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"  # checked against the model list on 2026-12-23; PROVIDER_MODEL overrides


class ConfigError(Exception):
    """The service refuses to start with a bad configuration. Messages never contain the secret."""


@dataclass(frozen=True)
class Settings:
    token: str
    provider: str
    # Test-only: lets a PDF comment line steer the fake provider. Never on unless exactly "1".
    fake_markers: bool = False
    # Only the agent holds a provider key (ADR 0005). Never in repr, so no log line or traceback can show it.
    provider_api_key: str = field(default="", repr=False)
    provider_model: str = ""
    # A bound on the model bill if the caller misbehaves (spec 006 rule 19).
    max_per_minute: int = DEFAULT_MAX_PER_MINUTE


def load_settings(env: Mapping[str, str]) -> Settings:
    token = env.get("AGENT_SERVICE_TOKEN", "")
    if token.strip() == "":
        raise ConfigError("AGENT_SERVICE_TOKEN is required")
    if len(token) < MIN_TOKEN_LENGTH:
        raise ConfigError(f"AGENT_SERVICE_TOKEN must be at least {MIN_TOKEN_LENGTH} characters")

    if token != token.strip() or not re.fullmatch(r"[\x21-\x7e]+", token):
        # HTTP strips whitespace around a header value, so such a secret could never match.
        raise ConfigError("AGENT_SERVICE_TOKEN must be printable ASCII without spaces")

    # No default: a deployment that forgets it must stop, not quietly serve the fake provider's invented answers.
    provider = env.get("EXTRACTION_PROVIDER", "")
    if provider not in KNOWN_PROVIDERS:
        raise ConfigError(f"EXTRACTION_PROVIDER must be set to one of: {', '.join(sorted(KNOWN_PROVIDERS))}")

    api_key = env.get("PROVIDER_API_KEY", "")
    if provider == "gemini":
        # The messages name the variable, never its value.
        if api_key == "":
            raise ConfigError("PROVIDER_API_KEY is required for the gemini provider")
        if len(api_key) > MAX_API_KEY_LENGTH or not re.fullmatch(r"[\x21-\x7e]+", api_key):
            raise ConfigError("PROVIDER_API_KEY must be printable ASCII without spaces")

    model = ""
    if provider == "gemini":
        model = env.get("PROVIDER_MODEL", "") or DEFAULT_GEMINI_MODEL
        if not re.fullmatch(r"[A-Za-z0-9._-]{1,80}", model):  # it becomes part of the request path
            raise ConfigError("PROVIDER_MODEL may only contain letters, digits, '.', '-' and '_'")

    per_minute = env.get("AGENT_MAX_PER_MINUTE", "") or str(DEFAULT_MAX_PER_MINUTE)
    if not re.fullmatch(r"[0-9]{1,3}", per_minute) or not 1 <= int(per_minute) <= HIGHEST_MAX_PER_MINUTE:
        raise ConfigError(f"AGENT_MAX_PER_MINUTE must be a whole number from 1 to {HIGHEST_MAX_PER_MINUTE}")

    return Settings(
        token=token,
        provider=provider,
        fake_markers=env.get("EXTRACTION_FAKE_MARKERS") == "1",
        provider_api_key=api_key if provider == "gemini" else "",
        provider_model=model,
        max_per_minute=int(per_minute),
    )
