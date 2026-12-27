# syntax=docker/dockerfile:1.7
# Multi-stage hardened BTP HRMS container supporting SERVICE_NAME=all|api|ai_assistant|worker|<service>

FROM python:3.12-slim AS builder

COPY --from=ghcr.io/astral-sh/uv:0.14.0 /uv /uvx /usr/local/bin/

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy

COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

COPY app ./app
RUN uv sync --frozen --no-dev


FROM python:3.12-slim AS runtime

RUN groupadd --gid 10001 hrms \
    && useradd --uid 10001 --gid hrms --create-home --shell /sbin/nologin hrms

WORKDIR /app
ENV PATH="/app/.venv/bin:${PATH}" \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8000 \
    SERVICE_NAME=all \
    INTEGRATION_MODE=mock

COPY --from=builder --chown=hrms:hrms /app/.venv /app/.venv
COPY --from=builder --chown=hrms:hrms /app/app /app/app
COPY --chown=hrms:hrms alembic.ini /app/alembic.ini
COPY --chown=hrms:hrms alembic /app/alembic
COPY --chown=hrms:hrms sql /app/sql
COPY --chown=hrms:hrms docker-entrypoint.sh /app/docker-entrypoint.sh
RUN chmod 0755 /app/docker-entrypoint.sh

USER hrms
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD python -c "import os, subprocess, sys, urllib.request; s = os.getenv('SERVICE_NAME', 'all'); p = os.getenv('PORT', '8000'); sys.exit(subprocess.call([sys.executable, '-m', 'app.worker.runner', '--healthcheck'])) if s == 'worker' else urllib.request.urlopen(f'http://127.0.0.1:{p}/api/v1/health', timeout=3)"

ENTRYPOINT ["/app/docker-entrypoint.sh"]
