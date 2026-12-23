import pytest

from agent_service.config import ConfigError, load_settings

GOOD = "k" * 40


def test_the_service_will_not_start_without_a_secret() -> None:
    with pytest.raises(ConfigError, match="AGENT_SERVICE_TOKEN"):
        load_settings({})


def test_a_short_secret_is_refused() -> None:
    with pytest.raises(ConfigError, match="at least 32"):
        load_settings({"AGENT_SERVICE_TOKEN": "k" * 31})


def test_a_blank_secret_is_refused() -> None:
    with pytest.raises(ConfigError):
        load_settings({"AGENT_SERVICE_TOKEN": " " * 40})


def test_the_provider_must_be_named() -> None:
    for env in ({}, {"EXTRACTION_PROVIDER": ""}):
        with pytest.raises(ConfigError, match="EXTRACTION_PROVIDER must be set"):
            load_settings({"AGENT_SERVICE_TOKEN": GOOD, **env})
    assert load_settings({"AGENT_SERVICE_TOKEN": GOOD, "EXTRACTION_PROVIDER": "fake"}).provider == "fake"


def test_an_unknown_provider_is_refused_until_one_is_added() -> None:
    with pytest.raises(ConfigError, match="EXTRACTION_PROVIDER"):
        load_settings({"AGENT_SERVICE_TOKEN": GOOD, "EXTRACTION_PROVIDER": "some-llm"})


def test_the_error_never_contains_the_secret() -> None:
    with pytest.raises(ConfigError) as info:
        load_settings({"AGENT_SERVICE_TOKEN": "short-secret-value"})
    assert "short-secret-value" not in str(info.value)


def test_fake_markers_are_off_unless_exactly_one() -> None:
    assert load_settings({"AGENT_SERVICE_TOKEN": GOOD, "EXTRACTION_PROVIDER": "fake"}).fake_markers is False
    for value in ["", "0", "true", "yes", "1 ", "on"]:
        assert (
            load_settings(
                {"AGENT_SERVICE_TOKEN": GOOD, "EXTRACTION_PROVIDER": "fake", "EXTRACTION_FAKE_MARKERS": value}
            ).fake_markers
            is False
        )
    assert (
        load_settings(
            {"AGENT_SERVICE_TOKEN": GOOD, "EXTRACTION_PROVIDER": "fake", "EXTRACTION_FAKE_MARKERS": "1"}
        ).fake_markers
        is True
    )
