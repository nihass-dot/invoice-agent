"""Google Gemini over plain HTTPS (generateContent). One call, no tools, no retries, no SDK.

Why no SDK: the whole provider is one request and one response, so every failure is mapped here to one of two codes and
nothing a library might log or raise can carry the key or the document. The key travels only in a request header.
Nothing from the provider's error bodies is kept: an error says only what class of failure it was.
"""

import base64
import json
import re
import time
from typing import Any

import httpx

from agent_service.providers.base import ExtractionRequest, ProviderError, ProviderReply

BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
_TOTAL_TIMEOUT_SECONDS = 35.0  # the web app gives up at 45 s: the agent must answer, or fail, first
_CONNECT_TIMEOUT_SECONDS = 5.0
_MAX_RESPONSE_BYTES = 256 * 1024  # a real answer is well under 2 KB
# A real answer is under 400 tokens, but on a model that thinks first the budget is shared with the thinking: a number
# that is too small cuts the JSON off mid-way and every reading fails.
_MAX_OUTPUT_TOKENS = 8192
_WORD = re.compile(r"[A-Za-z0-9_]{1,40}")


class GeminiProvider:
    name = "gemini"

    def __init__(self, api_key: str, model: str, client: httpx.Client | None = None) -> None:
        self._api_key = api_key
        self._model = model
        self._client = client

    def __repr__(self) -> str:
        return f"GeminiProvider(model={self._model!r})"  # never the key

    def _body(self, request: ExtractionRequest) -> dict[str, Any]:
        file = request.file
        return {
            "systemInstruction": {"parts": [{"text": request.system_prompt}]},
            # The document is a file part, never text pasted into a prompt (spec 003 rule 5).
            # The agent offers the model no tool definitions at all.
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {"inlineData": {"mimeType": file.content_type, "data": base64.b64encode(file.data).decode()}},
                        {"text": request.user_prompt},
                    ],
                }
            ],
            # No "temperature": Google advises leaving it at the model's default for the newer models, and the JSON-only
            # mode already keeps the answer's shape fixed.
            "generationConfig": {
                "responseMimeType": "application/json",
                "maxOutputTokens": _MAX_OUTPUT_TOKENS,
            },
        }

    def _post(self, request: ExtractionRequest) -> bytes:
        url = f"{BASE_URL}/models/{self._model}:generateContent"
        headers = {"x-goog-api-key": self._api_key, "content-type": "application/json"}
        timeout = httpx.Timeout(_TOTAL_TIMEOUT_SECONDS, connect=_CONNECT_TIMEOUT_SECONDS)
        # httpx applies a timeout to each step, not to the whole call: this is the wall-clock limit.
        deadline = time.monotonic() + _TOTAL_TIMEOUT_SECONDS
        client = self._client or httpx.Client(timeout=timeout, follow_redirects=False)
        try:
            with client.stream("POST", url, json=self._body(request), headers=headers, timeout=timeout) as response:
                if response.status_code == 429:
                    raise ProviderError("provider_quota", "http_429")
                if response.status_code != 200:
                    # 400/401/403/404 (a bad key or model name) and 5xx alike: the reading service is not usable now.
                    raise ProviderError("provider_unavailable", f"http_{response.status_code}")
                received = bytearray()
                for chunk in response.iter_bytes():
                    received += chunk
                    if len(received) > _MAX_RESPONSE_BYTES:
                        raise ProviderError("provider_unavailable", "response_too_large")
                    if time.monotonic() > deadline:
                        raise ProviderError("provider_unavailable", "deadline")
                return bytes(received)
        except ProviderError:
            raise
        except Exception as error:
            # Timeouts, connection errors, anything else: a fixed code and the exception's class name. Never its text,
            # which could quote the URL or headers.
            diagnostic = type(error).__name__ if _WORD.fullmatch(type(error).__name__) else "error"
            error.__traceback__ = None
            raise ProviderError("provider_unavailable", diagnostic) from None
        finally:
            if self._client is None:
                client.close()

    def extract(self, request: ExtractionRequest) -> ProviderReply:
        raw = self._post(request)
        try:
            payload = _json_object(raw)
        except ValueError:
            raise ProviderError("provider_unavailable", "not_json") from None

        text = ""
        candidates = payload.get("candidates")
        if isinstance(candidates, list) and candidates and isinstance(candidates[0], dict):
            content = candidates[0].get("content")
            parts = content.get("parts") if isinstance(content, dict) else None
            if isinstance(parts, list):
                # A reply cut off or blocked has no text: that becomes an unusable answer, not an outage.
                text = "".join(
                    part["text"]
                    for part in parts
                    if isinstance(part, dict) and isinstance(part.get("text"), str) and part.get("thought") is not True
                )
        note = _note(payload, candidates)
        usage = payload.get("usageMetadata")
        usage = usage if isinstance(usage, dict) else {}
        model_version = payload.get("modelVersion")
        return ProviderReply(
            text=text,
            model=model_version if isinstance(model_version, str) and model_version else self._model,
            provider=self.name,
            input_tokens=_count(usage.get("promptTokenCount")),
            output_tokens=_count(usage.get("candidatesTokenCount")) + _count(usage.get("thoughtsTokenCount")),
            used_vision=True,  # Gemini reads a PDF page as an image as well as text
            note=note,
        )


def _count(value: object) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else 0


def _json_object(raw: bytes) -> dict[str, Any]:
    parsed = json.loads(raw)
    if not isinstance(parsed, dict):
        raise ValueError("not an object")
    return parsed


def _word(value: object) -> str:
    return value if isinstance(value, str) and _WORD.fullmatch(value) else ""


def _note(payload: dict[str, Any], candidates: object) -> str:
    """Why a reply is empty or cut short, as one fixed word (a finish or block reason), for the evaluation command."""
    feedback = payload.get("promptFeedback")
    block = _word(feedback.get("blockReason")) if isinstance(feedback, dict) else ""
    finish = ""
    if isinstance(candidates, list) and candidates and isinstance(candidates[0], dict):
        finish = _word(candidates[0].get("finishReason"))
    if block:
        return f"blocked_{block}"
    return "" if finish in ("", "STOP") else finish
