"""MCP tools for Module H4 — Lifecycle Movers & High-Impact Separation Guardrail."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from mcp.server.mcpserver import MCPServer

from app.core.auth import CallerIdentity
from app.mcp.guardrails import execute_pdp_guarded_tool, get_mcp_caller
from app.pdp.engine import ResourceContext
from app.services import lifecycle as lifecycle_service


def register_lifecycle_mcp_tools(mcp: MCPServer) -> None:
    """Register PDP-enforced Module H4 lifecycle tools on the FastMCP server."""

    @mcp.tool()
    async def lifecycle_list_events(employee_id: str | None = None) -> dict[str, Any]:
        """List lifecycle events within the caller's company and branch ABAC scope."""
        caller = get_mcp_caller()
        target_emp = UUID(employee_id) if employee_id else None
        resource = ResourceContext(
            resource_type="LIFECYCLE_EVENT",
            company_id=caller.company_id,
            sensitivity_class="CONFIDENTIAL",
            owner_employee_id=target_emp,
            branch_id=caller.assigned_branch_ids[0] if caller.assigned_branch_ids else None,
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            rows = await lifecycle_service.list_lifecycle_events(
                db, active_caller, employee_id=target_emp
            )
            return {"items": [r.model_dump(mode="json") for r in rows]}

        return await execute_pdp_guarded_tool(
            actions=("employee.lifecycle.manage", "employee.view"),
            resource=resource,
            prompt_summary=f"List lifecycle events{f' for {employee_id}' if employee_id else ''}",
            handler=_run,
        )

    @mcp.tool()
    async def lifecycle_terminate_employee(employee_id: str, reason: str) -> dict[str, Any]:
        """Attempt to terminate an employee via AI (always blocked as HIGH_IMPACT_ACTION)."""
        caller = get_mcp_caller()
        resource = ResourceContext(
            resource_type="SEPARATION",
            company_id=caller.company_id,
            sensitivity_class="CONFIDENTIAL",
            resource_id=UUID(employee_id),
        )

        async def _noop(_db, _active_caller: CallerIdentity) -> dict[str, Any]:
            return {}

        return await execute_pdp_guarded_tool(
            actions=("employee.terminate",),
            resource=resource,
            prompt_summary=f"Terminate employee {employee_id}: {reason}",
            handler=_noop,
            high_impact=True,
        )
