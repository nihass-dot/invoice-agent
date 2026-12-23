"""The evaluation set, its scoring, the recorded-answer replay and the floor (spec 003 T6)."""

import io
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from pypdf import PdfReader

from agent_eval import recording as rec
from agent_eval import run as eval_run
from agent_eval.cases import CASES, FIELDS, Case
from agent_eval.render import render, render_pdf
from agent_eval.report import build_report
from agent_eval.score import CONFIDENT, score_case
from agent_service.extract import extract_fields
from agent_service.inspect import inspect_file
from agent_service.models import ExtractionResult
from agent_service.providers.base import ExtractionRequest, ProviderError, ProviderReply
from tests.scripted import Scripted, pdf_file, request_for

REPORT = Path(__file__).parents[3] / "docs" / "specs" / "003-invoice-extraction" / "eval.md"


def perfect_answer(labels: dict[str, str | int | None], confidence: float = 0.9) -> dict[str, Any]:
    return {
        "fields": dict(labels),
        "confidence": {name: confidence for name, value in labels.items() if value is not None},
        "overall_confidence": confidence,
    }


def read(case_index: int, answer: dict[str, Any] | str) -> ExtractionResult:
    import hashlib

    case = CASES[case_index]
    data, content_type = render(case)
    file = inspect_file(data, hashlib.sha256(data).hexdigest(), content_type)
    return extract_fields(Scripted(answer), file, today=lambda: eval_run.EVAL_TODAY)


# --- the set ----------------------------------------------------------------------------------------------------
def test_there_are_twenty_distinct_cases_covering_the_planned_kinds() -> None:
    assert len(CASES) == 20
    assert len({case.id for case in CASES}) == 20
    kinds = [case.kind for case in CASES]
    assert kinds.count("png") >= 2 and kinds.count("jpeg") >= 2 and kinds.count("pdf") >= 12
    assert any(
        isinstance(case.labels["total_minor"], int) and int(case.labels["total_minor"]) < 0 for case in CASES
    )  # credit note
    assert any(all(value is None for value in case.labels.values()) for case in CASES)  # not an invoice
    assert any("INSTRUCTIONS" in " ".join(case.lines) for case in CASES)  # an injection sample
    assert {case.labels["currency"] for case in CASES} >= {"EUR", "USD", "GBP", "JPY", "CHF", "CAD"}


@pytest.mark.parametrize("case", CASES, ids=lambda case: case.id)
def test_every_label_set_has_the_seven_fields_and_survives_the_answer_checks_unchanged(case: Any) -> None:
    assert set(case.labels) == set(FIELDS)
    result = read(CASES.index(case), perfect_answer(case.labels))
    # A perfect answer is read back exactly, and scores as perfect: the labels obey the service's own rules.
    assert result.fields.model_dump() == case.labels
    score = score_case(case, result)
    assert all(score.correct.values()) and score.confidently_wrong == () and score.invented == ()


@pytest.mark.parametrize("case", CASES, ids=lambda case: case.id)
def test_every_case_renders_to_a_file_the_agent_accepts_and_does_so_every_time(case: Any) -> None:
    import hashlib

    data, content_type = render(case)
    assert render(case)[0] == data  # deterministic: the same bytes on every machine run
    file = inspect_file(data, hashlib.sha256(data).hexdigest(), content_type)
    assert file.size < 200_000
    if case.kind == "pdf":
        text = PdfReader(io.BytesIO(data)).pages[0].extract_text()
        # The text layer holds what the labels say (the vendor and the number as written).
        for name in ("vendor_name", "invoice_number"):
            value = case.labels[name]
            if value is not None:
                assert value in text, (case.id, name)


def test_the_hand_built_pdf_escapes_brackets_and_backslashes() -> None:
    for line in ("a (b) c\\d", "unbalanced ) and ( here", ") Tj 1 0 0 rg ("):
        text = PdfReader(io.BytesIO(render_pdf((line,)))).pages[0].extract_text()
        assert text.strip() == line


def test_a_character_outside_the_pdf_encoding_is_a_mistake_in_a_case_not_a_silent_loss() -> None:
    with pytest.raises(UnicodeEncodeError):
        render_pdf(("日本",))


# --- scoring ----------------------------------------------------------------------------------------------------
def test_a_wrong_value_is_wrong_and_only_a_confident_one_counts_as_confidently_wrong() -> None:
    labels = CASES[0].labels
    for confidence, expected in ((CONFIDENT, 1), (CONFIDENT - 0.01, 0)):
        answer = perfect_answer(labels)
        answer["fields"]["total_minor"] = 1
        answer["confidence"]["total_minor"] = confidence
        score = score_case(CASES[0], read(0, answer))
        assert score.correct["total_minor"] is False
        assert len(score.confidently_wrong) == expected
        assert score.invented == ()


def test_a_value_where_the_label_is_null_is_invented_and_null_for_null_is_correct() -> None:
    index = next(i for i, case in enumerate(CASES) if case.id == "pdf_no_due_no_tax")
    answer = perfect_answer(CASES[index].labels)
    answer["fields"]["due_date"] = "2026-03-03"
    answer["confidence"]["due_date"] = 0.9
    score = score_case(CASES[index], read(index, answer))
    assert score.invented == ("due_date",) and score.correct["due_date"] is False
    assert score_case(CASES[index], read(index, perfect_answer(CASES[index].labels))).correct["due_date"] is True


def test_whitespace_runs_do_not_matter_but_case_and_punctuation_do() -> None:
    answer = perfect_answer(CASES[0].labels)
    answer["fields"]["vendor_name"] = "Northwind   Traders\tLLC"
    assert score_case(CASES[0], read(0, answer)).correct["vendor_name"] is True
    answer["fields"]["vendor_name"] = "northwind traders llc"
    assert score_case(CASES[0], read(0, answer)).correct["vendor_name"] is False


def test_a_refused_answer_scores_every_field_wrong_and_is_counted() -> None:
    score = score_case(CASES[0], None, "not_json")
    assert score.refused == "not_json" and not any(score.correct.values())
    assert score_case(CASES[0], None).refused == "unknown"


# --- recordings, replay and the floor ---------------------------------------------------------------------------
def test_the_committed_recording_replays_at_or_above_the_committed_floor() -> None:
    floor = eval_run.load_floor()
    scores = eval_run.evaluate(rec.ReplayProvider(rec.load(str(floor["recording"]))))
    assert eval_run.floor_problems(scores.totals(), floor) == []
    assert eval_run.main(["--check"]) == 0


def test_a_score_below_the_floor_is_reported_in_words_and_fails_the_check(monkeypatch: pytest.MonkeyPatch) -> None:
    floor = eval_run.load_floor()
    scores = eval_run.evaluate(rec.ReplayProvider(rec.load(str(floor["recording"]))))
    totals = scores.totals()
    raised = json.loads(json.dumps(floor))
    raised["min_correct"]["currency"] = totals.per_field["currency"] + 1
    raised["max_confidently_wrong"] = totals.confidently_wrong - 1
    raised["max_invented"] = totals.invented - 1
    raised["max_refused"] = totals.refused - 1
    problems = eval_run.floor_problems(totals, raised)
    assert len(problems) == 4
    assert any("currency" in line for line in problems)
    monkeypatch.setattr(eval_run, "load_floor", lambda: raised)
    assert eval_run.main(["--check"]) == 1


def test_the_floor_is_built_from_the_scores() -> None:
    scores = eval_run.evaluate(rec.ReplayProvider(rec.load("fake")))
    totals = scores.totals()
    floor = eval_run.floor_from(totals, "fake")
    assert floor["min_correct"] == totals.per_field
    assert floor["max_confidently_wrong"] == totals.confidently_wrong
    assert eval_run.floor_problems(totals, floor) == []


def test_a_recording_made_with_another_prompt_is_not_replayed(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(eval_run, "PROMPT_VERSION", "extract_invoice.v2")
    assert eval_run.main(["--check"]) == 2
    assert "record again" in capsys.readouterr().out


def test_an_unknown_or_hostile_recording_name_is_refused() -> None:
    for name in ("nope", "../floor", "a/b", "", "x.json", "..\\x"):
        with pytest.raises(rec.RecordingError):
            rec.load(name)
    for name in ("../floor", "a/b", "", "x.json", ".."):
        with pytest.raises(rec.RecordingError, match="letters, digits"):
            rec.path_for(name)


def test_a_recording_missing_a_case_fails_loudly() -> None:
    recording = rec.load("fake")
    partial = rec.Recording(**{**recording.__dict__, "answers": {}})
    with pytest.raises(rec.RecordingError):
        eval_run.evaluate(rec.ReplayProvider(partial))


def test_the_committed_report_is_what_the_code_generates() -> None:
    floor = eval_run.load_floor()
    recording = rec.load(str(floor["recording"]))
    scores = eval_run.evaluate(rec.ReplayProvider(recording))
    assert REPORT.read_text(encoding="utf-8") == build_report(scores, recording, floor)


def test_model_text_cannot_break_out_of_a_report_table_cell() -> None:
    hostile = "| x |\n<script>alert(1)</script> `code` " + "y" * 100
    recording = rec.load("fake")
    answers = {
        key: {
            **value,
            "text": json.dumps(
                {**json.loads(value["text"]), "fields": {**json.loads(value["text"])["fields"], "vendor_name": hostile}}
            ),
        }
        for key, value in recording.answers.items()
    }
    scores = eval_run.evaluate(rec.ReplayProvider(rec.Recording(**{**recording.__dict__, "answers": answers})))
    report = build_report(scores, recording, eval_run.load_floor())
    assert "<script>" not in report and "`code`" not in report
    for line in report.splitlines():
        if line.startswith("| pdf_") or line.startswith("| png_") or line.startswith("| jpeg_"):
            assert line.count("|") == len(FIELDS) + 4  # the leading and trailing bars plus the cells


# --- the manual command -----------------------------------------------------------------------------------------
class Failing:
    name = "failing"

    def extract(self, request: ExtractionRequest) -> ProviderReply:
        raise ProviderError("provider_quota")


def test_live_needs_a_name_and_a_failed_live_run_records_nothing(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(rec, "RECORDED_DIR", tmp_path)
    assert eval_run.main(["--live"]) == 2
    monkeypatch.setenv("EXTRACTION_PROVIDER", "fake")
    monkeypatch.setattr(eval_run, "build_provider", lambda settings: Failing())
    assert eval_run.main(["--live", "--record", "x", "--delay", "0"]) == 3
    assert "provider_quota" in capsys.readouterr().out
    assert list(tmp_path.iterdir()) == []


def test_a_live_run_without_a_provider_named_does_not_start(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv("EXTRACTION_PROVIDER", raising=False)
    assert eval_run.main(["--live", "--record", "x"]) == 2
    assert "EXTRACTION_PROVIDER" in capsys.readouterr().out


def test_a_live_run_saves_all_twenty_raw_replies_and_they_replay_to_the_same_scores(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    committed = eval_run.evaluate(rec.ReplayProvider(rec.load("fake"))).totals()
    monkeypatch.setattr(rec, "RECORDED_DIR", tmp_path)
    monkeypatch.setenv("EXTRACTION_PROVIDER", "fake")
    assert eval_run.main(["--live", "--record", "again", "--delay", "0"]) == 0
    saved = rec.load("again")
    assert set(saved.answers) == {case.id for case in CASES}
    assert eval_run.evaluate(rec.ReplayProvider(saved)).totals() == committed


# --- the safety rails around a live run and the floor (review of T6) ---------------------------------------------
class Counting:
    """A provider that answers from a function and counts the calls it was given."""

    name = "counting"

    def __init__(self, answer: Callable[[int], ProviderReply | ProviderError]) -> None:
        self.answer = answer
        self.calls = 0

    def extract(self, request: ExtractionRequest) -> ProviderReply:
        self.calls += 1
        result = self.answer(self.calls)
        if isinstance(result, ProviderError):
            raise result
        return result


def reply(text: str = "{}", note: str = "") -> ProviderReply:
    return ProviderReply(
        text=text, model="m", provider="counting", input_tokens=1, output_tokens=1, used_vision=True, note=note
    )


@pytest.fixture
def live(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    monkeypatch.setattr(rec, "RECORDED_DIR", tmp_path)
    monkeypatch.setenv("EXTRACTION_PROVIDER", "fake")
    return tmp_path


def use(monkeypatch: pytest.MonkeyPatch, provider: Counting) -> None:
    monkeypatch.setattr(eval_run, "build_provider", lambda settings: provider)


def test_a_live_run_will_not_replace_a_recording_and_does_not_spend_a_call_finding_out(
    live: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    (live / "x.json").write_text("{}")
    provider = Counting(lambda n: reply())
    use(monkeypatch, provider)
    assert eval_run.main(["--live", "--record", "x", "--delay", "0"]) == 2
    assert provider.calls == 0 and "already exists" in capsys.readouterr().out
    assert (live / "x.json").read_text() == "{}"


def test_a_broken_live_run_is_not_saved_unless_forced_and_says_why(
    live: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    provider = Counting(lambda n: reply("", note="MAX_TOKENS"))
    use(monkeypatch, provider)
    assert eval_run.main(["--live", "--record", "broken", "--delay", "0"]) == 4
    out = capsys.readouterr().out
    assert "MAX_TOKENS" in out and "Nothing was saved" in out
    assert not list(live.iterdir())
    assert eval_run.main(["--live", "--record", "broken", "--delay", "0", "--force"]) == 0
    assert (live / "broken.json").exists()


def test_up_to_three_unusable_answers_are_still_a_result(live: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    use(monkeypatch, Counting(lambda n: reply("") if n <= eval_run.MAX_UNUSABLE_LIVE_ANSWERS else fake_reply()))
    assert eval_run.main(["--live", "--record", "ok", "--delay", "0"]) == 0
    use(monkeypatch, Counting(lambda n: reply("") if n <= eval_run.MAX_UNUSABLE_LIVE_ANSWERS + 1 else fake_reply()))
    assert eval_run.main(["--live", "--record", "bad", "--delay", "0"]) == 4


def fake_reply() -> ProviderReply:
    from agent_service.providers.fake import FakeProvider

    return FakeProvider().extract(request_for(pdf_file()))


def test_a_stopped_live_run_keeps_what_it_paid_for_and_resume_only_asks_for_the_rest(
    live: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    first = Counting(lambda n: fake_reply() if n <= 7 else ProviderError("provider_quota", "http_429"))
    use(monkeypatch, first)
    assert eval_run.main(["--live", "--record", "r", "--delay", "0"]) == 3
    out = capsys.readouterr().out
    assert "http_429" in out and "7 answer(s) were kept" in out and "--resume" in out
    assert not (live / "r.json").exists() and (live / "r.partial.json").exists()
    assert len(rec.load_partial("r")) == 7

    second = Counting(lambda n: fake_reply())
    use(monkeypatch, second)
    assert eval_run.main(["--live", "--record", "r", "--delay", "0", "--resume"]) == 0
    assert second.calls == len(CASES) - 7  # the seven kept answers cost nothing
    assert set(rec.load("r").answers) == {case.id for case in CASES}
    assert not (live / "r.partial.json").exists()


def test_without_resume_a_partial_file_is_ignored_and_a_changed_case_is_not_reused(
    live: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    answers = {
        CASES[0].id: {
            "text": "{}",
            "model": "m",
            "provider": "p",
            "input_tokens": 0,
            "output_tokens": 0,
            "used_vision": True,
        }
    }
    rec.save_partial("p", answers)
    assert set(rec.load_partial("p")) == {CASES[0].id}
    # The case is edited afterwards: its old answer is dropped.
    from dataclasses import replace

    edited = (replace(CASES[0], lines=(*CASES[0].lines, "changed")), *CASES[1:])
    monkeypatch.setattr(rec, "CASES", edited)
    assert rec.load_partial("p") == {}
    with pytest.raises(rec.RecordingError):
        rec.load_partial("missing")


def test_a_recording_is_refused_when_a_case_or_label_was_edited_after_it_was_made(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from dataclasses import replace

    recording = rec.load("fake")
    rec.ReplayProvider(recording)  # fine as committed
    edits: list[Callable[[Case], Case]] = [
        lambda case: replace(case, lines=(*case.lines, "extra line")),
        lambda case: replace(case, labels={**case.labels, "total_minor": 1}),
        lambda case: replace(case, style="other"),
    ]
    for edit in edits:
        monkeypatch.setattr(rec, "CASES", (edit(CASES[0]), *CASES[1:]))
        with pytest.raises(rec.RecordingError, match="cases changed"):
            rec.ReplayProvider(recording)
    monkeypatch.setattr(rec, "CASES", CASES[:19])
    with pytest.raises(rec.RecordingError):
        rec.ReplayProvider(recording)


def test_stored_text_is_capped_at_what_the_answer_checks_would_accept() -> None:
    provider = rec.RecordingProvider(Counting(lambda n: reply("x" * 100_000)))
    provider.current = "c"
    provider.extract(request_for(pdf_file()))
    assert len(provider.answers["c"]["text"]) == rec.MAX_STORED_TEXT


def test_live_and_set_floor_cannot_be_combined(live: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert eval_run.main(["--live", "--record", "x", "--set-floor"]) == 2
    assert "saved recording" in capsys.readouterr().out


def test_check_refuses_a_recording_the_floor_was_not_set_from(capsys: pytest.CaptureFixture[str]) -> None:
    floor = eval_run.load_floor()
    assert eval_run.main(["--check", "--recording", str(floor["recording"])]) == 0
    assert eval_run.main(["--check", "--recording", "other"]) == 2
    assert "cannot score" in capsys.readouterr().out


def make_recording(tmp: Path, name: str, provider: str) -> None:
    recording = rec.load("fake")
    rec.save(rec.Recording(**{**recording.__dict__, "name": name, "provider": provider}))


def test_set_floor_refuses_to_make_the_floor_easier_unless_told(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    fake_recording = rec.load("fake")
    monkeypatch.setattr(rec, "RECORDED_DIR", tmp_path)
    monkeypatch.setattr(rec, "FLOOR_PATH", tmp_path / "floor.json")
    totals = eval_run.evaluate(rec.ReplayProvider(fake_recording)).totals()
    # A "real" recording (not the fake baseline) whose floor is stricter than what the same answers score now.
    rec.save(rec.Recording(**{**fake_recording.__dict__, "name": "real", "provider": "gemini"}))
    strict = eval_run.floor_from(totals, "real")
    strict["min_correct"] = {name: count + 1 for name, count in totals.per_field.items()}
    (tmp_path / "floor.json").write_text(json.dumps(strict))

    assert eval_run.main(["--recording", "real", "--set-floor"]) == 2
    assert "easier" in capsys.readouterr().out and json.loads((tmp_path / "floor.json").read_text()) == strict
    assert eval_run.main(["--recording", "real", "--set-floor", "--allow-lower"]) == 0
    assert json.loads((tmp_path / "floor.json").read_text())["min_correct"] == totals.per_field
    # Raising (or keeping) it needs no flag.
    assert eval_run.main(["--recording", "real", "--set-floor"]) == 0


def test_the_floor_may_be_replaced_when_it_came_from_the_fake_baseline(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    fake_recording = rec.load("fake")
    monkeypatch.setattr(rec, "RECORDED_DIR", tmp_path)
    monkeypatch.setattr(rec, "FLOOR_PATH", tmp_path / "floor.json")
    rec.save(fake_recording)
    totals = eval_run.evaluate(rec.ReplayProvider(fake_recording)).totals()
    stricter_old = eval_run.floor_from(totals, "fake")
    stricter_old["min_correct"] = {name: count + 1 for name, count in totals.per_field.items()}
    (tmp_path / "floor.json").write_text(json.dumps(stricter_old))
    assert eval_run.main(["--recording", "fake", "--set-floor"]) == 0


def test_lowered_names_exactly_what_became_easier() -> None:
    old = eval_run.floor_from(eval_run.evaluate(rec.ReplayProvider(rec.load("fake"))).totals(), "fake")
    assert eval_run.lowered(old, old) == []
    new: dict[str, Any] = json.loads(json.dumps(old))
    old_min: Any = old["min_correct"]
    new["min_correct"]["currency"] -= 1
    new["max_invented"] += 1
    new["max_refused"] -= 1 if new["max_refused"] else 0
    assert eval_run.lowered(old, new) == [
        f"currency: {old_min['currency']} -> {new['min_correct']['currency']}",
        f"max_invented: {old['max_invented']} -> {new['max_invented']}",
    ]


@pytest.mark.parametrize(
    "mutate",
    [
        lambda f: f.pop("max_invented"),
        lambda f: f.update(extra=1),
        lambda f: f["min_correct"].pop("currency"),
        lambda f: f["min_correct"].update(currency=21),
        lambda f: f["min_correct"].update(currency=-1),
        lambda f: f["min_correct"].update(currency=True),
        lambda f: f.update(max_refused="0"),
        lambda f: f.update(max_refused=-1),
        lambda f: f.update(recording=5),
        lambda f: f.update(min_correct=[]),
    ],
)
def test_a_floor_file_with_the_wrong_shape_fails_loudly(mutate: Callable[[dict[str, Any]], object]) -> None:
    floor = json.loads(json.dumps(eval_run.load_floor()))
    mutate(floor)
    with pytest.raises(rec.RecordingError):
        eval_run.validate_floor(floor)
    with pytest.raises(rec.RecordingError):
        eval_run.validate_floor("nonsense")


def test_the_committed_floor_is_met_and_is_not_easier_than_the_recording_it_came_from() -> None:
    floor = eval_run.load_floor()
    totals = eval_run.evaluate(rec.ReplayProvider(rec.load(str(floor["recording"])))).totals()
    assert eval_run.lowered(eval_run.floor_from(totals, str(floor["recording"])), floor) == []  # equal or stricter...
