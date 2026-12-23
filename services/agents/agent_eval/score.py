"""Scores one answer against its labels. Counting, not percentages, so a floor is an exact integer."""

from dataclasses import dataclass, field

from agent_eval.cases import FIELDS, Case
from agent_service.models import ExtractionResult

CONFIDENT = 0.8  # an answer at least this sure that is wrong is "confidently wrong", the costly kind of error


@dataclass(frozen=True)
class CaseScore:
    case_id: str
    refused: str | None  # the agent's refusal detail when the answer could not be used at all
    correct: dict[str, bool]
    got: dict[str, str | int | None]
    confidently_wrong: tuple[str, ...]
    invented: tuple[str, ...]  # a value where the label is null
    problems: tuple[str, ...]


@dataclass(frozen=True)
class Totals:
    cases: int
    per_field: dict[str, int]
    whole_invoice: int
    refused: int
    confidently_wrong: int
    invented: int


@dataclass
class Scores:
    cases: list[CaseScore] = field(default_factory=list)

    def totals(self) -> Totals:
        return Totals(
            cases=len(self.cases),
            per_field={name: sum(score.correct[name] for score in self.cases) for name in FIELDS},
            whole_invoice=sum(all(score.correct.values()) for score in self.cases),
            refused=sum(score.refused is not None for score in self.cases),
            confidently_wrong=sum(len(score.confidently_wrong) for score in self.cases),
            invented=sum(len(score.invented) for score in self.cases),
        )


def score_case(case: Case, result: ExtractionResult | None, refused: str | None = None) -> CaseScore:
    if result is None:
        return CaseScore(case.id, refused or "unknown", dict.fromkeys(FIELDS, False), dict.fromkeys(FIELDS), (), (), ())
    got = result.fields.model_dump()
    confidence: dict[str, float] = {str(key): value for key, value in result.confidence.items()}
    correct: dict[str, bool] = {}
    wrong_confident: list[str] = []
    invented: list[str] = []
    for name in FIELDS:
        # The answer checks have already tidied whitespace runs. Case and punctuation are content: copy exactly.
        expected, value = case.labels[name], got[name]
        correct[name] = expected == value
        if value is not None and expected is None:
            invented.append(name)
        if value is not None and expected != value and (confidence.get(name) or 0) >= CONFIDENT:
            wrong_confident.append(name)
    return CaseScore(case.id, None, correct, got, tuple(wrong_confident), tuple(invented), tuple(result.problems))
