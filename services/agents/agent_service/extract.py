"""From the model's raw text to a checked result (spec 003 rules 2, 5, 6 and 11).

Three stages, in this order:
1. Parse: the reply must be one JSON object of exactly the expected shape. Anything else (prose, a second object,
   extra keys, wrong types) is `invalid_answer`. Nothing is extracted from text that is not that object.
2. Normalize: tidy what the database cannot hold (control characters, over-long text, impossible dates, a currency
   that is not three letters) and say so in `problems`. A value that cannot be stored becomes null; it is never made up.
3. Plausibility: values that can be stored but look wrong (negative total, tax above total, dates out of range, due
   before invoice date, unknown currency) are kept and flagged, so a person decides. They are not silently fixed.

`problems` holds fixed tokens only, never text from the document or the model. The final result is validated again by
`ExtractionResult`, so what leaves this module is always something the database can record.
"""

import datetime
import json
import re
import time
import unicodedata
from collections.abc import Callable
from typing import Annotated, Any, NoReturn

from pydantic import Field, ValidationError

from agent_service.currencies import ISO_4217
from agent_service.errors import AgentError
from agent_service.inspect import InspectedFile
from agent_service.models import ExtractionResult, FieldName, Strict, Unit
from agent_service.prompts import PROMPT_VERSION, load_prompt
from agent_service.providers.base import ExtractionProvider, ExtractionRequest

MAX_REPLY_CHARACTERS = 20_000  # a real answer is well under 1 KB; the rest is noise or an attack
_MAX_MINOR = 10**15
_MAX_INT4 = 2**31 - 1
_MIN_DATE = datetime.date(1990, 1, 1)
_TEXT_LIMITS: dict[str, int] = {"vendor_name": 200, "invoice_number": 100}
_DATE_FIELDS = ("invoice_date", "due_date")
_AMOUNT_FIELDS = ("total_minor", "tax_minor")
_ALL_FIELDS: tuple[FieldName, ...] = (
    "vendor_name",
    "invoice_number",
    "invoice_date",
    "due_date",
    "currency",
    "total_minor",
    "tax_minor",
)

_FENCE = re.compile(r"\A```(?:json)?\s*(?P<body>.*?)\s*```\Z", re.DOTALL | re.IGNORECASE)
_DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
# Characters that print as nothing (format characters such as zero-width, direction-changing and "tag" characters,
# private use, unassigned, lone surrogates) can hide text from a person while a program still reads it: removed.
_INVISIBLE_CATEGORIES = frozenset({"Cf", "Co", "Cn", "Cs"})
_PLAIN_WHITESPACE = "\t\n\r"


class ModelFields(Strict):
    """Exactly what the model may say. Provenance and problems are never the model's to supply."""

    vendor_name: str | None
    invoice_number: str | None
    invoice_date: str | None
    due_date: str | None
    currency: str | None
    total_minor: int | None
    tax_minor: int | None


class ModelAnswer(Strict):
    fields: ModelFields
    confidence: dict[FieldName, Unit]
    overall_confidence: Annotated[float, Field(ge=0, le=1)]


def _invalid(detail: str) -> NoReturn:
    # Not even field names are returned: the reply is the model's, shaped by the invoice's text.
    # `from None`: the validation error being handled quotes part of the reply, and must not travel with this one.
    raise AgentError("invalid_answer", detail, 502) from None


def _no_duplicates(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    keys = [key for key, _ in pairs]
    if len(keys) != len(set(keys)):
        raise ValueError("duplicate key")
    return dict(pairs)


def _no_constants(_: str) -> NoReturn:
    raise ValueError("NaN and Infinity are not JSON")


def parse_reply(text: object) -> ModelAnswer:
    if not isinstance(text, str) or len(text) > MAX_REPLY_CHARACTERS:
        _invalid("not_json")
    body = text.strip()
    if body.startswith("```"):
        # Models often wrap JSON in one fence despite being told not to. One fence is tolerated; prose is not.
        fenced = _FENCE.match(body)
        if fenced is None:
            _invalid("not_json")
        body = fenced.group("body")
    try:
        data = json.loads(body, object_pairs_hook=_no_duplicates, parse_constant=_no_constants)
    except (ValueError, RecursionError):
        _invalid("not_json")
    try:
        return ModelAnswer.model_validate(data)
    except ValidationError:
        _invalid("shape")


def _clean(raw: str) -> tuple[str, bool]:
    """Returns the cleaned text and whether anything other than ordinary whitespace had to be removed or replaced."""
    kept: list[str] = []
    altered = False
    for char in raw:
        category = unicodedata.category(char)
        if category in _INVISIBLE_CATEGORIES:
            altered = True  # removed
        elif category == "Cc" and char not in _PLAIN_WHITESPACE:
            kept.append(" ")  # NUL, escape, and the like: a space, and a reason
            altered = True
        else:
            kept.append(char)  # includes tab, line breaks and the Unicode line and paragraph separators
    return " ".join("".join(kept).split()), altered


def _years_after(day: datetime.date, years: int) -> datetime.date:
    try:
        return day.replace(year=day.year + years)
    except ValueError:  # 29 February
        return day.replace(year=day.year + years, day=28)


class _Problems:
    def __init__(self) -> None:
        self.items: list[str] = []

    def add(self, token: str) -> None:
        if token not in self.items:
            self.items.append(token)


def _normalize(answer: ModelAnswer, problems: _Problems) -> tuple[dict[str, str | int | None], dict[FieldName, float]]:
    raw = answer.fields.model_dump()
    values: dict[str, str | int | None] = {}

    for name, limit in _TEXT_LIMITS.items():
        original = raw[name]
        if original is None or original.strip() == "":
            values[name] = None
            continue
        cleaned, altered = _clean(original)
        if cleaned == "":
            values[name] = None
            problems.add(f"{name}_unreadable")
            continue
        values[name] = cleaned[:limit].rstrip()
        if len(cleaned) > limit:
            problems.add(f"{name}_truncated")
        if altered:
            problems.add(f"{name}_cleaned")

    for name in _DATE_FIELDS:
        original = raw[name]
        if original is None or original.strip() == "":
            values[name] = None
            continue
        candidate = original.strip()
        values[name] = None
        if _DATE.fullmatch(candidate):
            try:
                datetime.date.fromisoformat(candidate)
                values[name] = candidate
            except ValueError:
                pass
        if values[name] is None:
            problems.add(f"{name}_unreadable")

    currency = raw["currency"]
    if currency is None or currency.strip() == "":
        values["currency"] = None
    else:
        code = currency.strip().upper()
        # ASCII letters only: str.upper() also turns "ß" into "SS" and the database check is [A-Z]{3}.
        values["currency"] = code if re.fullmatch(r"[A-Z]{3}", code) else None
        if values["currency"] is None:
            problems.add("currency_unreadable")

    for name in _AMOUNT_FIELDS:
        amount = raw[name]
        if amount is not None and abs(amount) > _MAX_MINOR:
            values[name] = None
            problems.add(f"{name.removesuffix('_minor')}_out_of_range")
        else:
            values[name] = amount

    confidence: dict[FieldName, float] = {}
    for name in _ALL_FIELDS:
        if values[name] is None:
            continue  # a confidence for a value that is not there says nothing
        if name in answer.confidence:
            confidence[name] = answer.confidence[name]
        else:
            confidence[name] = 0.0
            problems.add("confidence_missing")
    return values, confidence


def _check_plausibility(values: dict[str, str | int | None], today: datetime.date, problems: _Problems) -> None:
    total = values["total_minor"] if isinstance(values["total_minor"], int) else None
    tax = values["tax_minor"] if isinstance(values["tax_minor"], int) else None
    if total is not None and total < 0:
        problems.add("negative_total")
    if tax is not None and tax < 0:
        problems.add("negative_tax")
    if total is not None and tax is not None and total >= 0 and tax >= 0 and tax > total:
        problems.add("tax_exceeds_total")

    latest = _years_after(today, 2)
    dates: dict[str, datetime.date] = {}
    for name in _DATE_FIELDS:
        value = values[name]
        if isinstance(value, str):
            dates[name] = datetime.date.fromisoformat(value)
            if not _MIN_DATE <= dates[name] <= latest:
                problems.add(f"{name}_out_of_range")
    if "invoice_date" in dates and "due_date" in dates and dates["due_date"] < dates["invoice_date"]:
        problems.add("due_before_invoice")

    currency = values["currency"]
    if currency is not None and currency not in ISO_4217:
        problems.add("unknown_currency")

    if all(value is None for value in values.values()):
        problems.add("no_fields_found")


def _as_text(value: object) -> str:
    # A provider SDK may report no model name or no usage: that is "unknown" and 0, not a crash.
    return value if isinstance(value, str) else ""


def _as_count(value: object) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


def _label(value: str) -> str:
    cleaned = _clean(value)[0][:100].rstrip()
    return cleaned or "unknown"


def build_result(
    answer: ModelAnswer,
    *,
    model: str,
    provider: str,
    prompt_version: str,
    input_tokens: int,
    output_tokens: int,
    duration_ms: int,
    used_vision: bool,
    today: datetime.date,
) -> ExtractionResult:
    problems = _Problems()
    values, confidence = _normalize(answer, problems)
    _check_plausibility(values, today, problems)
    try:
        return ExtractionResult.model_validate(
            {
                "fields": values,
                "confidence": confidence,
                "overall_confidence": answer.overall_confidence,
                "problems": problems.items,
                "provenance": {
                    "model": _label(model),
                    "prompt_version": _label(prompt_version),
                    "provider": _label(provider),
                    "input_tokens": min(max(input_tokens, 0), _MAX_INT4),
                    "output_tokens": min(max(output_tokens, 0), _MAX_INT4),
                    "duration_ms": min(max(duration_ms, 0), _MAX_INT4),
                    "used_vision": used_vision,
                },
            }
        )
    except ValidationError:
        # Defense in depth: normalization should make this unreachable. If it ever is not, refuse, never store.
        _invalid("shape")


def _utc_today() -> datetime.date:
    return datetime.datetime.now(datetime.UTC).date()


def extract_fields(
    provider: ExtractionProvider,
    file: InspectedFile,
    today: Callable[[], datetime.date] = _utc_today,
) -> ExtractionResult:
    """Exactly one provider call: no retries (a retry doubles cost and a limit counts runs), no other calls."""
    prompt = load_prompt(PROMPT_VERSION)
    request = ExtractionRequest(
        file=file, system_prompt=prompt.system, user_prompt=prompt.user, prompt_version=prompt.version
    )
    started = time.monotonic()
    reply = provider.extract(request)
    duration_ms = round((time.monotonic() - started) * 1000)
    answer = parse_reply(reply.text)
    return build_result(
        answer,
        model=_as_text(reply.model),
        provider=_as_text(reply.provider),
        prompt_version=prompt.version,
        input_tokens=_as_count(reply.input_tokens),
        output_tokens=_as_count(reply.output_tokens),
        duration_ms=duration_ms,
        used_vision=reply.used_vision,
        today=today(),
    )
