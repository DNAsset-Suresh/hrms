"""BTP HRMS Model Context Protocol (MCP) server package."""

from app.mcp.server import create_mcp_asgi_app, mcp

__all__ = ["create_mcp_asgi_app", "mcp"]
