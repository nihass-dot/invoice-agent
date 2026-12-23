"""Recorded raw replies of one provider for the 20 cases. Replaying them through the real parsing, cleaning and
plausibility code is what CI does: no network, no key, and a change in that code shows up as a change in the scores."""

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from agent_eval.cases import CASES, fingerprint
from agent_service.providers.base import ExtractionProvider, ExtractionRequest, ProviderReply

HERE = Path(__file__).parent
RECORDED_DIR = HERE / "recorded"
FLOOR_PATH = HERE / "floor.json"
# Anything longer is refused by the answer checks anyway (MAX_REPLY_CHARACTERS), so a longer stored text adds nothing.
MAX_STORED_TEXT = 20_001


class RecordingError(Exception):
    """The recording cannot be used. The message is safe to show (no reply text)."""


@dataclass(frozen=True)
class Recording:
    name: str
    provider: str
    model: str
    prompt_version: str
    recorded_on: str
    answers: dict[str, dict[str, Any]]  # case id -> {text, model, provider, input_tokens, output_tokens, used_vision}
    fingerprints: dict[str, str]  # case id -> fingerprint of the case as it was when recorded


def _checked_name(name: str) -> str:
    if not name.replace("_", "").replace("-", "").isalnum():
        raise RecordingError("recording names are letters, digits, - and _")
    return name


def path_for(name: str) -> Path:
    return RECORDED_DIR / f"{_checked_name(name)}.json"


def partial_path_for(name: str) -> Path:
    return RECORDED_DIR / f"{_checked_name(name)}.partial.json"


def current_fingerprints() -> dict[str, str]:
    return {case.id: fingerprint(case) for case in CASES}


def load(name: str) -> Recording:
    try:
        raw = json.loads(path_for(name).read_text(encoding="utf-8"))
        return Recording(
            name=name,
            provider=str(raw["provider"]),
            model=str(raw["model"]),
            prompt_version=str(raw["prompt_version"]),
            recorded_on=str(raw["recorded_on"]),
            answers={str(key): dict(value) for key, value in raw["answers"].items()},
            fingerprints={str(key): str(value) for key, value in raw["fingerprints"].items()},
        )
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise RecordingError(f"cannot read recording {name!r}") from error


def save(recording: Recording) -> Path:
    path = path_for(recording.name)
    path.parent.mkdir(parents=True, exist_ok=True)
    body = {
        "provider": recording.provider,
        "model": recording.model,
        "prompt_version": recording.prompt_version,
        "recorded_on": recording.recorded_on,
        "fingerprints": recording.fingerprints,
        "answers": recording.answers,
    }
    path.write_text(json.dumps(body, indent=2, ensure_ascii=False, sort_keys=True) + "\n", encoding="utf-8")
    return path


def save_partial(name: str, answers: dict[str, dict[str, Any]]) -> Path:
    """What a stopped live run got so far, so a quota or a network failure does not cost the calls already made."""
    path = partial_path_for(name)
    path.parent.mkdir(parents=True, exist_ok=True)
    body = {"fingerprints": current_fingerprints(), "answers": answers}
    path.write_text(json.dumps(body, indent=2, ensure_ascii=False, sort_keys=True) + "\n", encoding="utf-8")
    return path


def load_partial(name: str) -> dict[str, dict[str, Any]]:
    try:
        raw = json.loads(partial_path_for(name).read_text(encoding="utf-8"))
        answers = {str(key): dict(value) for key, value in raw["answers"].items()}
        prints = raw["fingerprints"]
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise RecordingError(f"cannot read the partial recording for {name!r}") from error
    now = current_fingerprints()
    # Only answers for cases that have not changed since are kept.
    return {key: value for key, value in answers.items() if key in now and prints.get(key) == now[key]}


class ReplayProvider:
    """Answers each call with the stored reply of the case named in `current`."""

    name = "replay"

    def __init__(self, recording: Recording) -> None:
        if recording.fingerprints != current_fingerprints():
            # The documents or labels were edited after the answers were recorded: the scores would compare an old
            # answer with a new label.
            raise RecordingError("the cases changed since this recording was made: record again")
        self.recording = recording
        self.current = ""

    def extract(self, request: ExtractionRequest) -> ProviderReply:
        stored = self.recording.answers.get(self.current)
        if stored is None:
            raise RecordingError(f"no recorded answer for {self.current!r}")
        return ProviderReply(
            text=stored["text"],
            model=stored["model"],
            provider=stored["provider"],
            input_tokens=stored["input_tokens"],
            output_tokens=stored["output_tokens"],
            used_vision=stored["used_vision"],
        )


class CaseProvider(Protocol):
    """A provider that is told which case it is answering (a real provider is never told: it only sees the file)."""

    name: str
    current: str

    def extract(self, request: ExtractionRequest) -> ProviderReply: ...


class RecordingProvider:
    """Wraps the real provider and keeps each raw reply, to be saved as a recording once all 20 have come back.
    Cases in `known` (from an earlier stopped run) are answered from there and cost no call."""

    def __init__(self, inner: ExtractionProvider, known: dict[str, dict[str, Any]] | None = None) -> None:
        self.inner = inner
        self.name = inner.name
        self.current = ""
        self.answers: dict[str, dict[str, Any]] = dict(known or {})
        self.notes: dict[str, str] = {}
        self.calls = 0

    def extract(self, request: ExtractionRequest) -> ProviderReply:
        stored = self.answers.get(self.current)
        if stored is not None:
            return ProviderReply(
                text=stored["text"],
                model=stored["model"],
                provider=stored["provider"],
                input_tokens=stored["input_tokens"],
                output_tokens=stored["output_tokens"],
                used_vision=stored["used_vision"],
            )
        self.calls += 1
        reply = self.inner.extract(request)
        self.answers[self.current] = {
            "text": reply.text[:MAX_STORED_TEXT],
            "model": reply.model,
            "provider": reply.provider,
            "input_tokens": reply.input_tokens,
            "output_tokens": reply.output_tokens,
            "used_vision": reply.used_vision,
        }
        if reply.note:
            self.notes[self.current] = reply.note
        return reply
