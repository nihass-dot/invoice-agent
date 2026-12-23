"""The prompts are files, versioned by name. A change to the text needs a new version (a test pins the hash), so the
`prompt_version` recorded with a result always says which words produced it."""

from dataclasses import dataclass
from functools import cache
from importlib import resources


@dataclass(frozen=True)
class Prompt:
    version: str
    system: str
    user: str


@cache
def load_prompt(version: str) -> Prompt:
    folder = resources.files("agent_service").joinpath("prompts")
    system = folder.joinpath(f"{version}.md").read_text(encoding="utf-8")
    user = folder.joinpath(f"{version}.user.md").read_text(encoding="utf-8")
    return Prompt(version=version, system=system.strip(), user=user.strip())


PROMPT_VERSION = "extract_invoice.v1"
