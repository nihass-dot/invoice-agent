from collections.abc import Mapping
from typing import Any

from agent_service.inspect import PDF, InspectedFile


class FakeProvider:
    """A deterministic stand-in for the model: used by tests and CI, and the default until a real provider is chosen."""

    name = "fake"

    def extract(self, file: InspectedFile) -> Mapping[str, Any]:
        return {
            "fields": {
                "vendor_name": "Fake Vendor Ltd",
                "invoice_number": f"FAKE-{file.sha256[:8].upper()}",
                "invoice_date": "2026-12-01",
                "due_date": "2026-12-31",
                "currency": "EUR",
                "total_minor": 123456,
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
            "problems": [],
            "provenance": {
                "model": "fake-model",
                "prompt_version": "fake-v1",
                "provider": "fake",
                "input_tokens": 0,
                "output_tokens": 0,
                "duration_ms": 0,
                "used_vision": file.content_type != PDF,
            },
        }
