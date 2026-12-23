"""The evaluation command.

python -m agent_eval.run --check                          replay the recording the floor names; exit 1
                                                          below the floor (CI)
python -m agent_eval.run --recording NAME --report FILE   replay another recording and write the markdown report
python -m agent_eval.run --live --record NAME             ask the provider chosen by EXTRACTION_PROVIDER (manual: it
                                                          needs that provider's key in the environment), record its
                                                          replies, and score them. After a stop (quota, network)
                                                          add --resume to keep the answers already paid for
python -m agent_eval.run --recording NAME --set-floor     set the floor to that recording's scores (it refuses to
                                                          lower any value unless --allow-lower is given)
"""

import argparse
import datetime
import hashlib
import json
import os
import sys
import time

from agent_eval import recording as rec
from agent_eval.cases import CASES, FIELDS
from agent_eval.render import render
from agent_eval.report import build_report
from agent_eval.score import Scores, Totals, score_case
from agent_service.config import ConfigError, load_settings
from agent_service.errors import AgentError
from agent_service.extract import extract_fields
from agent_service.inspect import inspect_file
from agent_service.prompts import PROMPT_VERSION
from agent_service.providers import build_provider
from agent_service.providers.base import ProviderError

# A fixed "today", so the date-range rule gives the same answer next year as it does now.
EVAL_TODAY = datetime.date(2026, 12, 31)
# A live run in which more cases than this come back unusable is a broken run (a wrong model name, a cut-off budget),
# not a result: it is not saved unless --force says so.
MAX_UNUSABLE_LIVE_ANSWERS = 3

EXIT_BAD_USAGE = 2
EXIT_STOPPED = 3
EXIT_BROKEN_RUN = 4


def evaluate(provider: rec.CaseProvider, *, delay: float = 0.0) -> Scores:
    """Runs every case through the real answer-checking code. A ProviderError is not caught: the caller decides."""
    scores = Scores()
    for index, case in enumerate(CASES):
        if index and delay:
            time.sleep(delay)
        provider.current = case.id
        data, content_type = render(case)
        file = inspect_file(data, hashlib.sha256(data).hexdigest(), content_type)
        try:
            result = extract_fields(provider, file, today=lambda: EVAL_TODAY)
            scores.cases.append(score_case(case, result))
        except AgentError as error:
            scores.cases.append(score_case(case, None, error.detail))
    return scores


def validate_floor(floor: object) -> dict[str, object]:
    """The floor file must have exactly the expected shape: a half-edited file must fail loudly, not pass quietly."""
    if not isinstance(floor, dict) or set(floor) != {
        "recording",
        "min_correct",
        "max_refused",
        "max_confidently_wrong",
        "max_invented",
    }:
        raise rec.RecordingError("floor.json has the wrong keys")
    min_correct = floor["min_correct"]
    numbers = [floor[key] for key in ("max_refused", "max_confidently_wrong", "max_invented")]
    if (
        not isinstance(floor["recording"], str)
        or not isinstance(min_correct, dict)
        or set(min_correct) != set(FIELDS)
        or not all(isinstance(value, int) and not isinstance(value, bool) and value >= 0 for value in numbers)
        or not all(
            isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= len(CASES) for v in min_correct.values()
        )
    ):
        raise rec.RecordingError("floor.json has values of the wrong kind")
    return floor


def load_floor() -> dict[str, object]:
    try:
        return validate_floor(json.loads(rec.FLOOR_PATH.read_text(encoding="utf-8")))
    except (OSError, ValueError) as error:
        raise rec.RecordingError("cannot read floor.json") from error


def floor_problems(totals: Totals, floor: dict[str, object]) -> list[str]:
    """What is below the floor, in words. Empty when the scores meet it."""
    problems: list[str] = []
    min_correct = floor["min_correct"]
    if not isinstance(min_correct, dict):
        raise rec.RecordingError("floor.json has values of the wrong kind")
    for name in FIELDS:
        if totals.per_field[name] < min_correct[name]:
            problems.append(f"{name}: {totals.per_field[name]} correct, the floor is {min_correct[name]}")
    for key, value in (
        ("max_refused", totals.refused),
        ("max_confidently_wrong", totals.confidently_wrong),
        ("max_invented", totals.invented),
    ):
        limit = floor[key]
        if not isinstance(limit, int):
            raise rec.RecordingError("floor.json has values of the wrong kind")
        if value > limit:
            problems.append(f"{key.removeprefix('max_')}: {value}, the most allowed is {limit}")
    return problems


def floor_from(totals: Totals, recording_name: str) -> dict[str, object]:
    return {
        "recording": recording_name,
        "min_correct": dict(totals.per_field),
        "max_refused": totals.refused,
        "max_confidently_wrong": totals.confidently_wrong,
        "max_invented": totals.invented,
    }


def lowered(old: dict[str, object], new: dict[str, object]) -> list[str]:
    """What a new floor makes easier than the old one."""
    old_min, new_min = old["min_correct"], new["min_correct"]
    assert isinstance(old_min, dict) and isinstance(new_min, dict)
    easier = [f"{name}: {old_min[name]} -> {new_min[name]}" for name in FIELDS if new_min[name] < old_min[name]]
    for key in ("max_refused", "max_confidently_wrong", "max_invented"):
        old_limit, new_limit = old[key], new[key]
        assert isinstance(old_limit, int) and isinstance(new_limit, int)
        if new_limit > old_limit:
            easier.append(f"{key}: {old_limit} -> {new_limit}")
    return easier


def _out(text: str) -> None:
    sys.stdout.write(text + "\n")


def _print(scores: Scores) -> None:
    totals = scores.totals()
    for name in FIELDS:
        _out(f"{name:15} {totals.per_field[name]:2}/{totals.cases}")
    _out(
        f"whole invoice {totals.whole_invoice}/{totals.cases}, refused {totals.refused}, "
        f"confidently wrong {totals.confidently_wrong}, invented {totals.invented}"
    )


def _live(record_as: str, delay: float, resume: bool, force: bool) -> tuple[Scores, rec.Recording] | int:
    try:
        # The evaluation never serves requests, so it needs no service secret: a placeholder satisfies the loader.
        settings = load_settings({"AGENT_SERVICE_TOKEN": "e" * 32, **os.environ})
        target = rec.path_for(record_as)
        known = rec.load_partial(record_as) if resume else {}
    except (ConfigError, rec.RecordingError) as error:
        _out(f"Cannot start: {error}")
        return EXIT_BAD_USAGE
    if target.exists() and not force:
        # Checked before any call: the quota is not spent to find out.
        _out(f"{target.name} already exists. Choose another name, or pass --force to replace it.")
        return EXIT_BAD_USAGE

    recorder = rec.RecordingProvider(build_provider(settings), known)
    try:
        scores = evaluate(recorder, delay=delay)
    except ProviderError as error:
        kept = rec.save_partial(record_as, recorder.answers) if recorder.answers else None
        detail = f" ({error.diagnostic})" if error.diagnostic else ""
        _out(f"Stopped at {recorder.current}: {error.code}{detail}. {recorder.calls} call(s) were made.")
        if kept:
            _out(f"{len(recorder.answers)} answer(s) were kept in {kept.name}; add --resume to carry on from there.")
        return EXIT_STOPPED

    empty = [case_id for case_id, answer in recorder.answers.items() if not str(answer["text"]).strip()]
    unusable = max(len(empty), scores.totals().refused)
    if unusable > MAX_UNUSABLE_LIVE_ANSWERS and not force:
        for case_id in empty:
            _out(f"{case_id}: empty reply ({recorder.notes.get(case_id, 'no reason given')})")
        _out(
            f"{unusable} of {len(CASES)} answers were unusable: this looks like a broken run (model name, output "
            "budget, key), not a result. Nothing was saved; pass --force to save it anyway."
        )
        return EXIT_BROKEN_RUN

    first = recorder.answers[CASES[0].id]
    recording = rec.Recording(
        name=record_as,
        provider=str(first["provider"]),
        model=str(first["model"]),
        prompt_version=PROMPT_VERSION,
        recorded_on=datetime.datetime.now(datetime.UTC).date().isoformat(),
        answers=recorder.answers,
        fingerprints=rec.current_fingerprints(),
    )
    _out(f"Recorded {len(recorder.answers)} answers to {rec.save(recording)}")
    rec.partial_path_for(record_as).unlink(missing_ok=True)
    return scores, recording


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="agent_eval.run")
    parser.add_argument("--recording", default=None, help="replay this recording (default: the one the floor names)")
    parser.add_argument("--live", action="store_true", help="call the configured provider (manual, needs its key)")
    parser.add_argument("--record", default=None, help="with --live: the name to record the replies under")
    parser.add_argument("--resume", action="store_true", help="with --live: reuse the answers of a stopped run")
    parser.add_argument("--force", action="store_true", help="with --live: replace a recording, or save a broken run")
    parser.add_argument("--delay", type=float, default=5.0, help="with --live: seconds between calls (free quotas)")
    parser.add_argument("--check", action="store_true", help="exit 1 when below the floor")
    parser.add_argument("--set-floor", action="store_true", help="write the floor from these scores")
    parser.add_argument("--allow-lower", action="store_true", help="with --set-floor: allow an easier floor")
    parser.add_argument("--report", default=None, help="write the markdown report to this file")
    args = parser.parse_args(argv)

    try:
        if args.live:
            if not args.record:
                _out("--live needs --record NAME")
                return EXIT_BAD_USAGE
            if args.set_floor:
                _out(
                    "--set-floor works on a saved recording: look at the live scores first, then run it without --live."
                )
                return EXIT_BAD_USAGE
            live = _live(args.record, args.delay, args.resume, args.force)
            if isinstance(live, int):
                return live
            scores, recording = live
        else:
            floor_recording = str(load_floor()["recording"])
            if args.check and args.recording and args.recording != floor_recording:
                _out(f"The floor was set from {floor_recording!r}; --check cannot score {args.recording!r} against it.")
                return EXIT_BAD_USAGE
            recording = rec.load(args.recording or floor_recording)
            if recording.prompt_version != PROMPT_VERSION:
                _out(f"The recording used prompt {recording.prompt_version}, not {PROMPT_VERSION}: record again.")
                return EXIT_BAD_USAGE
            scores = evaluate(rec.ReplayProvider(recording))

        _print(scores)
        totals = scores.totals()
        if args.set_floor:
            old = load_floor()
            new = floor_from(totals, recording.name)
            easier = lowered(old, new)
            old_is_baseline = rec.load(str(old["recording"])).provider == "fake"
            if easier and not args.allow_lower and not old_is_baseline:
                _out("The new floor is easier than the current one, so it was not written:")
                for line in easier:
                    _out(f"  {line}")
                _out("Pass --allow-lower if that is deliberate (and say why in the pull request).")
                return EXIT_BAD_USAGE
            rec.FLOOR_PATH.write_text(json.dumps(new, indent=2) + "\n", encoding="utf-8")
            _out("Floor written.")
        if args.report:
            with open(args.report, "w", encoding="utf-8") as handle:
                handle.write(build_report(scores, recording, load_floor()))
            _out(f"Report written to {args.report}")
        if args.check:
            problems = floor_problems(totals, load_floor())
            for line in problems:
                _out(f"BELOW THE FLOOR: {line}")
            return 1 if problems else 0
    except rec.RecordingError as error:
        _out(str(error))
        return EXIT_BAD_USAGE
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
