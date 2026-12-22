from typing import Literal

# The first six are the codes the database stores for a failed run (spec 003 T1); `unauthorized` and `bad_request`
# are answers about the request itself and are never stored.
ErrorCode = Literal[
    "unauthorized",
    "bad_request",
    "file_mismatch",
    "file_refused",
    "provider_unavailable",
    "provider_quota",
    "invalid_answer",
    "internal_error",
]


class AgentError(Exception):
    """A refusal the caller should see. `detail` is a short fixed word, never text taken from the file or the model."""

    def __init__(self, code: ErrorCode, detail: str, status_code: int) -> None:
        super().__init__(code)
        self.code: ErrorCode = code
        self.detail = detail
        self.status_code = status_code


def error_body(code: str, detail: str) -> dict[str, dict[str, str]]:
    return {"error": {"code": code, "detail": detail}}
