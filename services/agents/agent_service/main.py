import asyncio
import os
from typing import Annotated, Literal

from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException

from agent_service.config import Settings, load_settings
from agent_service.errors import AgentError, error_body
from agent_service.guard import GuardMiddleware
from agent_service.inspect import inspect_file
from agent_service.limits import MAX_BODY_BYTES, MAX_FILE_BYTES
from agent_service.models import ExtractionResult
from agent_service.providers.base import ExtractionProvider, ProviderError
from agent_service.providers.fake import FakeProvider

_PROVIDER_STATUS = {"provider_unavailable": 503, "provider_quota": 429}
# At most this many files are parsed at once: a hostile PDF costs CPU and memory, and the event loop must stay free.
_MAX_CONCURRENT_INSPECTIONS = 4
_HTTP_DETAIL = {400: "body", 404: "not_found", 405: "method_not_allowed"}


def create_app(settings: Settings | None = None, provider: ExtractionProvider | None = None) -> FastAPI:
    settings = settings or load_settings(os.environ)
    provider = provider or FakeProvider()  # T6 picks a real one from settings.provider

    # No interactive docs or schema route: the contract is in the plan, and fewer routes mean less to probe.
    app = FastAPI(title="Approval Desk agent service", docs_url=None, redoc_url=None, openapi_url=None)
    inspections = asyncio.Semaphore(_MAX_CONCURRENT_INSPECTIONS)
    app.add_middleware(
        GuardMiddleware,
        token=settings.token,
        max_body_bytes=MAX_BODY_BYTES,
        open_paths=frozenset({"/healthz"}),
    )

    @app.exception_handler(AgentError)
    async def agent_error(_: Request, error: AgentError) -> JSONResponse:
        return JSONResponse(error_body(error.code, error.detail), status_code=error.status_code)

    @app.exception_handler(RequestValidationError)
    async def bad_request(_: Request, error: RequestValidationError) -> JSONResponse:
        # Only the names of the offending fields: never the values, which may be anything the caller (or a file) sent.
        names = sorted({str(part) for item in error.errors() for part in item["loc"][1:2]})
        return JSONResponse(error_body("bad_request", ",".join(names) or "body"), status_code=422)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(_: Request, error: StarletteHTTPException) -> JSONResponse:
        # The framework's own errors (unknown path, wrong method, a broken multipart body), in the service's shape and
        # with fixed words: its messages can quote what was sent.
        detail = _HTTP_DETAIL.get(error.status_code, "request")
        return JSONResponse(error_body("bad_request", detail), status_code=error.status_code)

    @app.exception_handler(Exception)
    async def unexpected(_: Request, __: Exception) -> JSONResponse:
        # The exception text may contain paths, keys or file content, so none of it is returned or logged here.
        return JSONResponse(error_body("internal_error", "unexpected"), status_code=500)

    @app.get("/healthz")
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @app.post("/v1/extract-invoice")
    async def extract_invoice(
        file: Annotated[UploadFile, File()],
        expected_sha256: Annotated[str, Form(pattern=r"^[0-9a-f]{64}$")],
        expected_content_type: Annotated[Literal["application/pdf", "image/png", "image/jpeg"], Form()],
        request_id: Annotated[str, Form(pattern=r"^[A-Za-z0-9-]{8,64}$")],
    ) -> JSONResponse:
        try:
            data = await file.read(MAX_FILE_BYTES + 1)
            async with inspections:
                inspected = await run_in_threadpool(inspect_file, data, expected_sha256, expected_content_type)

            try:
                answer = await run_in_threadpool(provider.extract, inspected)
            except ProviderError as error:
                raise AgentError(error.code, "provider", _PROVIDER_STATUS[error.code]) from None

            try:
                result = ExtractionResult.model_validate(answer)
            except ValidationError:
                # Not even the field names are returned: the answer is the model's, shaped by the invoice's text.
                raise AgentError("invalid_answer", "shape", 502) from None
        except AgentError:
            raise
        except Exception:
            # Nothing from the exception is kept: its text can hold invoice text, a provider's request or a key, and
            # the server would otherwise log the traceback. The caller gets the same generic answer either way.
            raise AgentError("internal_error", "unexpected", 500) from None

        return JSONResponse(
            result.model_dump(mode="json"),
            headers={"x-request-id": request_id, "cache-control": "no-store"},
        )

    return app
