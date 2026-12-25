"""FastMCP server instance, ASGI auth wrapper for /mcp, and stdio entrypoint."""

from __future__ import annotations

import os
from uuid import UUID

from mcp.server.mcpserver import MCPServer
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app.core.auth import DEFAULT_DEV_COMPANY_ID, CallerIdentity, resolve_identity_from_headers
from app.core.errors import UnauthorizedError
from app.core.logging import get_correlation_id, set_correlation_id
from app.mcp.guardrails import bind_mcp_caller
from app.mcp.tools import register_hrms_mcp_tools

mcp = MCPServer("btp-hrms-mcp")
register_hrms_mcp_tools(mcp)


class McpAuthMiddleware:
    """ASGI middleware enforcing CallerIdentity on every /mcp request (fail closed 401)."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
        corr_id = set_correlation_id(headers.get("x-correlation-id"))
        try:
            caller = resolve_identity_from_headers(
                headers.get("authorization"),
                headers.get("x-dev-identity"),
            )
        except UnauthorizedError as exc:
            resp = JSONResponse(
                status_code=401,
                content={
                    "error": {
                        "code": "UNAUTHORIZED",
                        "message": exc.message,
                        "correlation_id": corr_id or get_correlation_id(),
                    }
                },
            )
            await resp(scope, receive, send)
            return

        session_ref = headers.get("mcp-session-id") or corr_id
        with bind_mcp_caller(caller, session_ref=session_ref):
            await self.app(scope, receive, send)


def create_mcp_asgi_app() -> ASGIApp:
    """Return the authenticated ASGI application to mount at /mcp on FastAPI."""
    inner = (
        mcp.streamable_http_app(streamable_http_path="/", stateless_http=True)
        if hasattr(mcp, "streamable_http_app")
        else mcp.sse_app()
    )
    return McpAuthMiddleware(inner)


def _stdio_caller_from_env() -> CallerIdentity:
    raw_user = os.getenv("MCP_CALLER_USER_ID")
    if not raw_user:
        raise RuntimeError("MCP_CALLER_USER_ID must be set when running stdio MCP mode.")
    roles = tuple(r.strip().upper() for r in os.getenv("MCP_CALLER_ROLES", "EMPLOYEE").split(",") if r.strip())
    return CallerIdentity(
        user_id=UUID(raw_user),
        company_id=UUID(os.getenv("MCP_CALLER_COMPANY_ID", str(DEFAULT_DEV_COMPANY_ID))),
        roles=roles,
        employee_id=UUID(os.getenv("MCP_CALLER_EMPLOYEE_ID")) if os.getenv("MCP_CALLER_EMPLOYEE_ID") else None,
        mfa_verified=os.getenv("MCP_CALLER_MFA_VERIFIED", "false").lower() == "true",
    )


if __name__ == "__main__":
    caller = _stdio_caller_from_env()
    with bind_mcp_caller(caller, session_ref="mcp-stdio"):
        mcp.run(transport="stdio")
