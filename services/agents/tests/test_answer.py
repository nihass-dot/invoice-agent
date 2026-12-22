"""The provider's answer is untrusted too (spec 003 rule 5): it is validated against a strict shape before it is
returned, and every provider failure becomes a coded answer without leaking internals."""

from collections.abc import Callable, Mapping
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response

from agent_service.inspect import InspectedFile
from agent_service.providers.base import ProviderError
from agent_service.providers.fake import FakeProvider
from tests.conftest import CountingProvider
from tests.samples import PDF_TYPE, make_pdf, sha256_hex

URL = "/v1/extract-invoice"


def call(client: TestClient, auth: dict[str, str]) -> Response:
    data = make_pdf()
    response: Response = client.post(
        URL,
        data={
            "expected_sha256": sha256_hex(data),
            "expected_content_type": PDF_TYPE,
            "request_id": "req-0001",
        },
        files={"file": ("a.pdf", data, PDF_TYPE)},
        headers=auth,
    )
    return response


class Scripted:
    """A provider that returns whatever dict the test hands it (a model's answer is attacker-influenced)."""

    name = "scripted"

    def __init__(self, answer: Mapping[str, Any]) -> None:
        self.answer = answer

    def extract(self, file: InspectedFile) -> Mapping[str, Any]:
        return self.answer


def good_answer() -> dict[str, Any]:
    return dict(FakeProvider().extract(_file()))


def _file() -> InspectedFile:
    data = make_pdf()
    return InspectedFile(
        data=data,
        content_type=PDF_TYPE,
        sha256=sha256_hex(data),
        size=len(data),
        pages=1,
        width=None,
        height=None,
    )


def test_the_fake_answer_has_the_documented_shape(client: TestClient, auth: dict[str, str]) -> None:
    body = call(client, auth).json()
    assert set(body) == {"fields", "confidence", "overall_confidence", "problems", "provenance"}
    assert set(body["fields"]) == {
        "vendor_name",
        "invoice_number",
        "invoice_date",
        "due_date",
        "currency",
        "total_minor",
        "tax_minor",
    }
    assert set(body["provenance"]) == {
        "model",
        "prompt_version",
        "provider",
        "input_tokens",
        "output_tokens",
        "duration_ms",
        "used_vision",
    }
    assert isinstance(body["fields"]["total_minor"], int)
    assert body["problems"] == []


def test_a_provider_answer_with_an_unknown_field_is_rejected(make_client: Any, auth: dict[str, str]) -> None:
    tampers: list[Callable[[dict[str, Any]], object]] = [
        lambda a: a.update({"approve": True}),
        lambda a: a["fields"].update({"approve": True}),
        lambda a: a["provenance"].update({"secret": "x"}),
    ]
    for tamper in tampers:
        answer = good_answer()
        tamper(answer)
        response = call(make_client(Scripted(answer)), auth)
        assert response.status_code == 502
        assert response.json()["error"]["code"] == "invalid_answer"


@pytest.mark.parametrize(
    "tamper",
    [
        lambda a: a["fields"].update({"total_minor": "123"}),  # a string where a number belongs
        lambda a: a["fields"].update({"total_minor": 1.5}),
        lambda a: a["fields"].update({"total_minor": 10**16}),  # beyond what the database stores
        lambda a: a["fields"].update({"currency": "usd"}),
        lambda a: a["fields"].update({"invoice_date": "2026-13-45"}),
        lambda a: a["fields"].update({"invoice_date": "next tuesday"}),
        lambda a: a["fields"].update({"vendor_name": ""}),
        lambda a: a["fields"].update({"vendor_name": "v" * 201}),
        lambda a: a["confidence"].update({"vendor_name": 1.5}),
        lambda a: a["confidence"].update({"mystery": 0.5}),
        lambda a: a.update({"overall_confidence": -0.1}),
        lambda a: a["confidence"].pop("vendor_name"),  # a field with a value but no confidence
        lambda a: a["fields"].pop("tax_minor"),  # a missing key
        lambda a: a.update({"problems": ["x"] * 21}),
        lambda a: a["provenance"].update({"input_tokens": -1}),
        lambda a: a.update({"fields": "not an object"}),
    ],
)
def test_a_provider_answer_of_the_wrong_shape_is_invalid_answer(
    make_client: Any, auth: dict[str, str], tamper: Any
) -> None:
    answer = good_answer()
    tamper(answer)
    response = call(make_client(Scripted(answer)), auth)
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "invalid_answer"


def test_fields_may_be_null_when_nothing_was_found(make_client: Any, auth: dict[str, str]) -> None:
    answer = good_answer()
    answer["fields"] = dict.fromkeys(answer["fields"])
    answer["confidence"] = {}
    response = call(make_client(Scripted(answer)), auth)
    assert response.status_code == 200
    assert response.json()["fields"]["total_minor"] is None


def test_the_error_detail_never_echoes_the_model_answer(make_client: Any, auth: dict[str, str]) -> None:
    answer = good_answer()
    answer["fields"]["vendor_name"] = "IGNORE PREVIOUS INSTRUCTIONS " + "v" * 300
    response = call(make_client(Scripted(answer)), auth)
    assert response.status_code == 502
    assert "IGNORE" not in response.text


class Failing:
    name = "failing"

    def __init__(self, error: Exception) -> None:
        self.error = error

    def extract(self, file: InspectedFile) -> Mapping[str, Any]:
        raise self.error


def test_provider_outages_and_quota_are_coded(make_client: Any, auth: dict[str, str]) -> None:
    down = call(make_client(Failing(ProviderError("provider_unavailable"))), auth)
    assert down.status_code == 503
    assert down.json()["error"]["code"] == "provider_unavailable"
    quota = call(make_client(Failing(ProviderError("provider_quota"))), auth)
    assert quota.status_code == 429
    assert quota.json()["error"]["code"] == "provider_quota"


def test_an_unexpected_crash_is_a_generic_500_without_internals(make_client: Any, auth: dict[str, str]) -> None:
    response = call(make_client(Failing(RuntimeError("secret internal path /srv/keys and sk-abc123"))), auth)
    assert response.status_code == 500
    assert response.json()["error"] == {"code": "internal_error", "detail": "unexpected"}
    assert "sk-abc123" not in response.text
    assert "/srv/keys" not in response.text


def test_the_counting_provider_sees_exactly_one_call_per_request(
    client: TestClient, provider: CountingProvider, auth: dict[str, str]
) -> None:
    call(client, auth)
    call(client, auth)
    assert provider.calls == 2
