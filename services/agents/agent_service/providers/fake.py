import json

from agent_service.inspect import PDF
from agent_service.providers.base import ExtractionRequest, ProviderReply


class FakeProvider:
    """A deterministic stand-in for the model: used by tests and CI, and the default until a real provider is chosen.
    It answers with text, like a model, so the whole parsing path is exercised."""

    name = "fake"

    def extract(self, request: ExtractionRequest) -> ProviderReply:
        file = request.file
        answer = {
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
        }
        return ProviderReply(
            text=json.dumps(answer),
            model="fake-model",
            provider="fake",
            input_tokens=0,
            output_tokens=0,
            used_vision=file.content_type != PDF,
        )
