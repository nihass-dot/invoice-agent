"""The fake provider's test markers: a PDF comment line steers what the stand-in answers, and nothing else does."""

import json

import pytest

from agent_service.inspect import InspectedFile
from agent_service.providers.base import ProviderError
from agent_service.providers.fake import HOSTILE_VENDOR, FakeProvider
from tests.samples import PDF_TYPE, make_pdf, sha256_hex
from tests.scripted import request_for


def file_with(comment: str) -> InspectedFile:
    data = make_pdf() + f"\n{comment}\n".encode()
    return InspectedFile(
        data=data, content_type=PDF_TYPE, sha256=sha256_hex(data), size=len(data), pages=1, width=None, height=None
    )


def answer_for(comment: str) -> dict[str, object]:
    reply = FakeProvider(markers=True).extract(request_for(file_with(comment)))
    parsed: dict[str, object] = json.loads(reply.text)
    return parsed


def test_without_a_marker_the_answer_is_the_ordinary_one() -> None:
    fields = answer_for("% unique 1234")["fields"]
    assert isinstance(fields, dict)
    assert fields["vendor_name"] == "Fake Vendor Ltd"
    assert fields["total_minor"] == 123456


def test_the_hostile_marker_gives_a_markup_vendor_name() -> None:
    fields = answer_for("% fake:hostile")["fields"]
    assert isinstance(fields, dict)
    assert fields["vendor_name"] == HOSTILE_VENDOR
    assert "<script>" in HOSTILE_VENDOR


def test_the_negative_marker_gives_a_negative_total() -> None:
    fields = answer_for("% fake:negative")["fields"]
    assert isinstance(fields, dict)
    assert fields["total_minor"] == -500


@pytest.mark.parametrize(
    ("marker", "field"),
    [("no_vendor", "vendor_name"), ("no_total", "total_minor"), ("no_currency", "currency")],
)
def test_the_empty_markers_leave_one_field_out(marker: str, field: str) -> None:
    answer = answer_for(f"% fake:{marker}")
    fields, confidence = answer["fields"], answer["confidence"]
    assert isinstance(fields, dict)
    assert isinstance(confidence, dict)
    assert [name for name, value in fields.items() if value is None] == [field]
    assert field not in confidence


def test_the_zero_marker_gives_a_total_of_zero() -> None:
    fields = answer_for("% fake:zero")["fields"]
    assert isinstance(fields, dict)
    assert fields["total_minor"] == 0


@pytest.mark.parametrize(("marker", "code"), [("unavailable", "provider_unavailable"), ("quota", "provider_quota")])
def test_the_failure_markers_raise_a_provider_error(marker: str, code: str) -> None:
    with pytest.raises(ProviderError) as caught:
        FakeProvider(markers=True).extract(request_for(file_with(f"% fake:{marker}")))
    assert caught.value.code == code


@pytest.mark.parametrize("comment", ["fake:hostile", "% fake:hostile and more", "%fake:hostile", "% FAKE:hostile"])
def test_only_an_exact_marker_line_counts(comment: str) -> None:
    fields = answer_for(comment)["fields"]
    assert isinstance(fields, dict)
    assert fields["vendor_name"] == "Fake Vendor Ltd"


@pytest.mark.parametrize("mode", ["hostile", "negative", "unavailable", "quota"])
def test_markers_are_ignored_unless_switched_on(mode: str) -> None:
    reply = FakeProvider().extract(request_for(file_with(f"% fake:{mode}")))
    fields = json.loads(reply.text)["fields"]
    assert fields["vendor_name"] == "Fake Vendor Ltd"
    assert fields["total_minor"] == 123456


def _post(markers: bool, comment: str) -> dict[str, object]:
    from fastapi.testclient import TestClient

    from agent_service.config import Settings
    from agent_service.main import create_app

    data = make_pdf() + f"\n{comment}\n".encode()
    token = "t" * 40
    app = create_app(Settings(token=token, provider="fake", fake_markers=markers))
    response = TestClient(app, raise_server_exceptions=False).post(
        "/v1/extract-invoice",
        data={"expected_sha256": sha256_hex(data), "expected_content_type": PDF_TYPE, "request_id": "req-0001"},
        files={"file": ("a.pdf", data, PDF_TYPE)},
        headers={"Authorization": f"Bearer {token}"},
    )
    body: dict[str, object] = response.json()
    return body


def test_the_running_service_honours_markers_only_when_started_with_the_switch() -> None:
    off = _post(False, "% fake:hostile")
    assert isinstance(off["fields"], dict)
    assert off["fields"]["vendor_name"] == "Fake Vendor Ltd"
    on = _post(True, "% fake:hostile")
    assert isinstance(on["fields"], dict)
    assert on["fields"]["vendor_name"] != "Fake Vendor Ltd"
