import json
import re
from typing import Any

from agent_service.inspect import PDF
from agent_service.providers.base import ExtractionRequest, ProviderError, ProviderReply

# The only way a test steers the fake: a PDF comment line such as "% fake:hostile", read from the bytes of the file so
# a test needs no side channel into the service. Off unless the service is started with EXTRACTION_FAKE_MARKERS=1:
# an uploaded file is attacker-controlled, so a marker must never pick a code path outside a test run.
_MARKER = re.compile(rb"^% fake:([a-z_]+)$", re.MULTILINE)
HOSTILE_VENDOR = "<img src=x onerror=alert(1)><script>window.__pwned = 1</script> & \"Evil\" 'Co'"

# "The model did not find it": one marker for each field an automatic approval needs (spec 004, rule 5).
_EMPTY = {"no_vendor": "vendor_name", "no_total": "total_minor", "no_currency": "currency"}


class FakeProvider:
    """A deterministic stand-in for the model: used by tests and CI, and the default until a real provider is chosen.
    It answers with text, like a model, so the whole parsing path is exercised."""

    name = "fake"

    def __init__(self, *, markers: bool = False) -> None:
        self.markers = markers

    def extract(self, request: ExtractionRequest) -> ProviderReply:
        file = request.file
        marker = _MARKER.search(file.data) if self.markers else None
        mode = marker.group(1).decode() if marker else ""
        if mode == "unavailable":
            raise ProviderError("provider_unavailable")
        if mode == "quota":
            raise ProviderError("provider_quota")

        vendor_name = HOSTILE_VENDOR if mode == "hostile" else "Fake Vendor Ltd"
        total_minor = -500 if mode == "negative" else 123456
        answer: dict[str, Any] = {
            "fields": {
                "vendor_name": vendor_name,
                "invoice_number": f"FAKE-{file.sha256[:8].upper()}",
                "invoice_date": "2026-12-01",
                "due_date": "2026-12-31",
                "currency": "EUR",
                "total_minor": total_minor,
                "tax_minor": 19706,
            },
            "confidence": {
                "vendor_name": 0.9,
                "invoice_number": 0.9,
                "invoice_date": 0.9,
                "due_date": 0.8,
                "currency": 0.99,
                "total_minor": 0.95,
                "tax_minor": 0.9,
            },
            "overall_confidence": 0.9,
        }
        if mode in _EMPTY:
            name = _EMPTY[mode]
            answer["fields"][name] = None
            answer["confidence"].pop(name)
        if mode == "zero":
            answer["fields"].update(total_minor=0, tax_minor=0)
        return ProviderReply(
            text=json.dumps(answer),
            model="fake-model",
            provider="fake",
            input_tokens=0,
            output_tokens=0,
            used_vision=file.content_type != PDF,
        )
