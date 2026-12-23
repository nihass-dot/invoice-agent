"""The shape of an extraction answer (the contract with the web app, plan.md "Contracts").

Strict on purpose: unknown properties are rejected, not ignored, and nothing is coerced. The limits mirror the
database's checks (spec 003 T1), so an answer that passes here can be recorded: text the database cannot store
(NUL and other control characters) and values past its limits are refused here, as an invalid answer, instead of
failing later inside the database and stranding the run until it goes stale.
"""

import datetime
import re
import unicodedata
from typing import Annotated, Literal, Self

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_validator

FieldName = Literal["vendor_name", "invoice_number", "invoice_date", "due_date", "currency", "total_minor", "tax_minor"]

_MAX_MINOR = 10**15
_MAX_INT4 = 2**31 - 1
_MAX_PROBLEMS_CHARACTERS = 1000  # the database caps the problems joined with commas
_DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
# Text the database could hold but nobody should: control characters (including NUL, which Postgres text cannot hold,
# and tabs and line breaks), format characters (zero-width, direction-changing, "tag" characters), private use,
# unassigned code points, lone surrogates (which cannot be encoded as UTF-8) and line or paragraph separators. Stricter
# than the web app's file-name rule on purpose: these values are shown to people and handed to later steps.
_UNSAFE_CATEGORIES = frozenset({"Cc", "Cf", "Co", "Cn", "Cs", "Zl", "Zp"})


def _safe_text(value: str) -> str:
    if any(unicodedata.category(char) in _UNSAFE_CATEGORIES for char in value) or value.strip() == "":
        raise ValueError("empty, or contains control or direction-changing characters")
    return value


Unit = Annotated[float, Field(ge=0, le=1)]
Text = Annotated[str, AfterValidator(_safe_text)]
Short = Annotated[Text, Field(min_length=1, max_length=100)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)


class Fields(Strict):
    # Every key is required (an explicit null means "not found"): a partial answer is a sign something went wrong.
    vendor_name: Annotated[Text, Field(min_length=1, max_length=200)] | None
    invoice_number: Annotated[Text, Field(min_length=1, max_length=100)] | None
    invoice_date: str | None
    due_date: str | None
    currency: Annotated[str, Field(pattern=r"^[A-Z]{3}$")] | None
    total_minor: Annotated[int, Field(ge=-_MAX_MINOR, le=_MAX_MINOR)] | None
    tax_minor: Annotated[int, Field(ge=-_MAX_MINOR, le=_MAX_MINOR)] | None

    @field_validator("invoice_date", "due_date")
    @classmethod
    def _real_iso_date(cls, value: str | None) -> str | None:
        if value is None:
            return None
        # ASCII digits only: fromisoformat alone also accepts forms like 2026-W01-1 that the database would refuse.
        if not _DATE.fullmatch(value):
            raise ValueError("not a YYYY-MM-DD date")
        try:
            datetime.date.fromisoformat(value)
        except ValueError:
            raise ValueError("not a real date") from None
        return value


class Provenance(Strict):
    model: Short
    prompt_version: Short
    provider: Short
    input_tokens: Annotated[int, Field(ge=0, le=_MAX_INT4)]
    output_tokens: Annotated[int, Field(ge=0, le=_MAX_INT4)]
    duration_ms: Annotated[int, Field(ge=0, le=_MAX_INT4)]
    used_vision: bool


class ExtractionResult(Strict):
    fields: Fields
    confidence: dict[FieldName, Unit]
    overall_confidence: Unit
    problems: Annotated[list[Short], Field(max_length=20)]
    provenance: Provenance

    @model_validator(mode="after")
    def _every_found_field_has_a_confidence(self) -> Self:
        for name, value in self.fields.model_dump().items():
            if value is not None and name not in self.confidence:
                raise ValueError(f"{name} has a value but no confidence")
        return self

    @model_validator(mode="after")
    def _problems_fit_the_database(self) -> Self:
        if len(",".join(self.problems)) > _MAX_PROBLEMS_CHARACTERS:
            raise ValueError("problems are too long together")
        return self
