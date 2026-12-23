"""The answer over HTTP: its documented shape, and how provider failures and unusable replies are coded without leaking
anything. The rules for what is accepted, cleaned and flagged are in test_extract.py."""

from typing import Any

from fastapi.testclient import TestClient
from httpx import Response

from agent_service.providers.base import ProviderError
from tests.conftest import CountingProvider
from tests.samples import PDF_TYPE, make_pdf, sha256_hex
from tests.scripted import Failing, Scripted, good_answer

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
    assert body["provenance"]["prompt_version"] == "extract_invoice.v1"


def test_a_reply_that_is_not_the_expected_object_is_invalid_answer(make_client: Any, auth: dict[str, str]) -> None:
    for text in ["Sure! The total is 12.", "{}", '{"fields": {}}', "[]"]:
        response = call(make_client(Scripted(text)), auth)
        assert response.status_code == 502
        assert response.json()["error"]["code"] == "invalid_answer"
        assert response.json()["error"]["detail"] in {"not_json", "shape"}


def test_an_implausible_answer_is_returned_with_its_problems_not_refused(
    make_client: Any, auth: dict[str, str]
) -> None:
    answer = good_answer()
    answer["fields"]["total_minor"] = -500
    response = call(make_client(Scripted(answer)), auth)
    assert response.status_code == 200
    assert response.json()["fields"]["total_minor"] == -500
    assert "negative_total" in response.json()["problems"]


def test_the_provenance_comes_from_the_service_not_from_the_model(make_client: Any, auth: dict[str, str]) -> None:
    provider = Scripted(good_answer(), model="m-1", provider="p-1", input_tokens=7, output_tokens=3, used_vision=True)
    body = call(make_client(provider), auth).json()
    assert body["provenance"]["model"] == "m-1"
    assert body["provenance"]["provider"] == "p-1"
    assert (body["provenance"]["input_tokens"], body["provenance"]["output_tokens"]) == (7, 3)
    assert body["provenance"]["used_vision"] is True
    assert body["provenance"]["prompt_version"] == "extract_invoice.v1"
    assert body["provenance"]["duration_ms"] >= 0


def test_fields_may_be_null_when_nothing_was_found(make_client: Any, auth: dict[str, str]) -> None:
    answer = good_answer()
    answer["fields"] = dict.fromkeys(answer["fields"])
    answer["confidence"] = {}
    response = call(make_client(Scripted(answer)), auth)
    assert response.status_code == 200
    assert response.json()["fields"]["total_minor"] is None
    assert response.json()["problems"] == ["no_fields_found"]


def test_the_error_detail_never_echoes_the_model_reply(make_client: Any, auth: dict[str, str]) -> None:
    answer = good_answer()
    answer["approve"] = "IGNORE PREVIOUS INSTRUCTIONS " + "v" * 300
    response = call(make_client(Scripted(answer)), auth)
    assert response.status_code == 502
    assert "IGNORE" not in response.text


def test_provider_outages_and_quota_are_coded(make_client: Any, auth: dict[str, str]) -> None:
    down = call(make_client(Failing(ProviderError("provider_unavailable"))), auth)
    assert down.status_code == 503
    assert down.json()["error"]["code"] == "provider_unavailable"
    quota = call(make_client(Failing(ProviderError("provider_quota"))), auth)
    assert quota.status_code == 429
    assert quota.json()["error"]["code"] == "provider_quota"


def test_a_provider_failure_is_not_retried(make_client: Any, auth: dict[str, str]) -> None:
    failing = Failing(ProviderError("provider_unavailable"))
    call(make_client(failing), auth)
    assert failing.calls == 1


def test_an_unusable_reply_is_not_retried(make_client: Any, auth: dict[str, str]) -> None:
    scripted = Scripted("not json at all")
    assert call(make_client(scripted), auth).status_code == 502
    assert len(scripted.requests) == 1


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
