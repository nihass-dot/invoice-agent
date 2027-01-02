# The agent service (ADR 0005). One process: the limit per minute is counted in memory.
FROM python:3.13.18-slim-bookworm@sha256:e7eb637a371cde6969075753238611dfda78dc9eeea4b5790708ebf4f1addee7 AS build
COPY requirements.txt /
# Ready-made packages only, so nothing is compiled and no install script runs.
RUN python -m venv /venv && /venv/bin/pip install --no-cache-dir --only-binary :all: -r /requirements.txt

FROM python:3.13.18-slim-bookworm@sha256:e7eb637a371cde6969075753238611dfda78dc9eeea4b5790708ebf4f1addee7
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin agent
WORKDIR /app
ENV PATH=/venv/bin:$PATH PYTHONDONTWRITEBYTECODE=1
COPY --from=build /venv /venv
COPY agent_service ./agent_service
USER agent
EXPOSE 8001
CMD ["uvicorn", "--factory", "agent_service.main:create_app", "--host", "0.0.0.0", "--port", "8001", "--no-access-log", "--timeout-graceful-shutdown", "45"]
