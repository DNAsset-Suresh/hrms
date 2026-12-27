"""FastAPI application factory for BTP HRMS (supports unified 'all', 3-unit MVP, or 10-service split)."""

from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any

from fastapi import FastAPI, Request, Response

from app.core.config import ServiceName, Settings, get_settings
from app.core.errors import register_exception_handlers
from app.core.logging import set_correlation_id
from app.core.security_guards import (
    apply_security_headers,
    validate_cookie_csrf_request,
    validate_production_security,
    validate_request_body_size,
)
from app.mcp.server import create_mcp_asgi_app, mcp
from app.services.service_registry import (
    build_v1_router_for_service,
    resolve_service_names,
    should_mount_mcp,
)


def _register_security_middleware(app: FastAPI, settings: Settings) -> None:
    @app.middleware("http")
    async def correlation_and_security_headers(request: Request, call_next) -> Response:
        corr_id = set_correlation_id(request.headers.get("X-Correlation-ID"))
        size_failure = await validate_request_body_size(request, settings)
        if size_failure is not None:
            apply_security_headers(size_failure, corr_id, settings)
            return size_failure
        csrf_failure = validate_cookie_csrf_request(request, settings)
        response: Response = csrf_failure if csrf_failure is not None else await call_next(request)
        apply_security_headers(response, corr_id, settings)
        return response


def create_app(service_name: ServiceName | None = None) -> FastAPI:
    """Create the BTP HRMS FastAPI app scoped to SERVICE_NAME (default: 'all')."""
    settings = get_settings()
    validate_production_security(settings)
    active_profile: ServiceName = service_name or settings.service_name
    mount_mcp = should_mount_mcp(active_profile)
    mounted_services = list(resolve_service_names(active_profile))

    @asynccontextmanager
    async def _lifespan(_app: FastAPI):
        if mount_mcp and hasattr(mcp, "session_manager"):
            async with mcp.session_manager.run():
                yield
        else:
            yield

    app = FastAPI(
        title=f"BTP HRMS ({active_profile})",
        version="0.1.0",
        description="BTP HRMS PostgreSQL + FastAPI + Central 6-Step PDP + MCP Server",
        lifespan=_lifespan,
    )

    _register_security_middleware(app, settings)

    register_exception_handlers(app)

    @app.get("/health", tags=["health"])
    async def liveness() -> dict[str, Any]:
        return {
            "status": "ok",
            "service": f"btp-hrms-{active_profile}",
            "service_name": active_profile,
            "integration_mode": settings.integration_mode,
            "mounted_services": mounted_services,
            "time": datetime.now(UTC).isoformat(),
        }

    app.include_router(build_v1_router_for_service(active_profile))
    if mount_mcp:
        app.mount("/mcp", create_mcp_asgi_app())
    return app


app = create_app()
