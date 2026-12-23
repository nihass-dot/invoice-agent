"""The final answer model mirrors what the database accepts. These tests feed it directly, so loosening it fails a test
even though `extract.py` cleans values before they get here."""

import datetime
import json
import random
import unicodedata
from typing import Any

import pytest
from pydantic import ValidationError

from agent_service.extract import build_result, parse_reply
from agent_service.models import ExtractionResult, Fields
from tests.scripted import good_answer

TODAY = datetime.date(2026, 12, 22)


def fields(**changes: Any) -> dict[str, Any]:
    base: dict[str, Any] = dict.fromkeys(Fields.model_fields)
    base.update(changes)
    return base


@pytest.mark.parametrize(
    "text",
    [
        "a\x00b",
        "a\nb",
        "a\tb",
        "a\u202eb",
        "a\u200bb",
        "a\u2060b",
        "a\u00adb",
        "a\ud800b",
        "a\ue000b",
        "a\u0378b",  # unassigned
        "a\u2028b",
        "a" + chr(0xE0041),
        "   ",
        "",
    ],
)
def test_text_the_database_or_a_reader_should_not_get_is_refused(text: str) -> None:
    with pytest.raises(ValidationError):
        Fields.model_validate(fields(vendor_name=text))
    with pytest.raises(ValidationError):
        Fields.model_validate(fields(invoice_number=text))


@pytest.mark.parametrize(
    "change",
    [
        {"currency": "usd"},
        {"currency": "US"},
        {"invoice_date": "2026-13-45"},
        {"invoice_date": "2026-W01-1"},
        {"invoice_date": "20261201"},
        {"total_minor": 10**15 + 1},
        {"tax_minor": -(10**15) - 1},
        {"total_minor": 1.5},
        {"vendor_name": "v" * 201},
        {"invoice_number": "n" * 101},
        {"unknown": 1},
    ],
)
def test_values_past_the_database_checks_are_refused(change: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        Fields.model_validate(fields(**change))


def result_dict(**changes: Any) -> dict[str, Any]:
    base = build_result(
        parse_reply(json.dumps(good_answer())),
        model="m",
        provider="p",
        prompt_version="v",
        input_tokens=1,
        output_tokens=1,
        duration_ms=1,
        used_vision=False,
        today=TODAY,
    ).model_dump()
    base.update(changes)
    return base


@pytest.mark.parametrize(
    "change",
    [
        {"confidence": {}},  # every found field needs a confidence
        {"problems": [""]},
        {"problems": ["p" * 101]},
        {"problems": ["x"] * 21},
        {"problems": ["p" * 100] * 11},  # past 1000 characters together
        {"problems": ["bad\x00reason"]},
        {"overall_confidence": 1.5},
        {
            "provenance": {
                "model": "m",
                "prompt_version": " ",
                "provider": "p",
                "input_tokens": 0,
                "output_tokens": 0,
                "duration_ms": 0,
                "used_vision": False,
            }
        },
        {
            "provenance": {
                "model": "m",
                "prompt_version": "v",
                "provider": "p",
                "input_tokens": 2**31,
                "output_tokens": 0,
                "duration_ms": 0,
                "used_vision": False,
            }
        },
        {
            "provenance": {
                "model": "m",
                "prompt_version": "v",
                "provider": "p",
                "input_tokens": 0,
                "output_tokens": -1,
                "duration_ms": 0,
                "used_vision": False,
            }
        },
    ],
)
def test_a_result_the_database_would_refuse_is_not_constructible(change: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        ExtractionResult.model_validate(result_dict(**change))


def test_a_valid_result_round_trips() -> None:
    assert ExtractionResult.model_validate(result_dict()).fields.currency == "EUR"


def test_random_text_either_becomes_storable_or_is_refused() -> None:
    """Whatever characters a reply holds, what leaves `build_result` obeys the database's rules, checked here with an
    independent re-statement of them (seeded, so a failure repeats)."""
    rng = random.Random(20261222)  # noqa: S311 (a repeatable test input, not security)
    pools = [
        range(0x00, 0x80),
        range(0x80, 0x250),
        range(0x2000, 0x2070),
        range(0xD800, 0xE000),
        range(0xE000, 0xE100),
        range(0xFE00, 0xFE10),
        range(0xFFF0, 0xFFFE),
        range(0x1F600, 0x1F640),
        range(0xE0000, 0xE0080),
    ]
    for _ in range(400):
        text = "".join(chr(rng.choice(rng.choice(pools))) for _ in range(rng.randint(0, 40)))
        answer = good_answer()
        answer["fields"]["vendor_name"] = text
        answer["fields"]["invoice_number"] = text[::-1]
        result = build_result(
            parse_reply(json.dumps(answer)),
            model=text,
            provider=text,
            prompt_version="v",
            input_tokens=0,
            output_tokens=0,
            duration_ms=0,
            used_vision=False,
            today=TODAY,
        )
        for value, limit in [(result.fields.vendor_name, 200), (result.fields.invoice_number, 100)]:
            if value is None:
                continue
            assert 1 <= len(value) <= limit
            assert value == value.strip()
            assert all(unicodedata.category(c) not in {"Cc", "Cf", "Co", "Cn", "Cs", "Zl", "Zp"} for c in value)
            value.encode("utf-8")  # must be encodable
        for label in (result.provenance.model, result.provenance.provider):
            assert 1 <= len(label) <= 100
            label.encode("utf-8")
