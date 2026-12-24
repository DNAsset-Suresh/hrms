"""FastAPI application factory for BTP HRMS."""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import FastAPI, Request, Response

from app.api.v1 import api_v1_router
from app.core.errors import register_exception_handlers
from app.core.logging import get_correlation_id, set_correlation_id


def create_app() -> FastAPI:
    """Create and configure the BTP HRMS FastAPI application."""
    app = FastAPI(
        title="BTP HRMS API",
        version="0.1.0",
        description="BTP HRMS PostgreSQL + FastAPI + Central 6-Step PDP Service",
    )

    @app.middleware("http")
    async def correlation_and_security_headers(request: Request, call_next) -> Response:
        corr_id = set_correlation_id(request.headers.get("X-Correlation-ID"))
        response: Response = await call_next(request)
        response.headers["X-Correlation-ID"] = corr_id or get_correlation_id()
        response.headers["Cache-Control"] = "no-store"
        return response

    register_exception_handlers(app)

    @app.get("/health", tags=["health"])
    async def liveness() -> dict[str, str]:
        return {
            "status": "ok",
            "service": "btp-hrms-api",
            "time": datetime.now(timezone.utc).isoformat(),
        }

    app.include_router(api_v1_router)
    return app


app = create_app()
