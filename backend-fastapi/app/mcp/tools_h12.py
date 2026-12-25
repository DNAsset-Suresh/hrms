"""MCP tools for Module H12 – District Offices, Field Officers & CRMS Personas."""

from __future__ import annotations

from typing import Any

from mcp.server.mcpserver import MCPServer

from app.core.auth import CallerIdentity
from app.mcp.guardrails import execute_pdp_guarded_tool, get_mcp_caller
from app.pdp.engine import ResourceContext
from app.services import organisation as dist_service


def register_h12_mcp_tools(mcp: MCPServer) -> None:
    """Register read-only PDP-gated H12 MCP tools."""

    @mcp.tool()
    async def districts_list_offices() -> dict[str, Any]:
        """List active district-to-office mappings for CRMS routing."""
        caller = get_mcp_caller()
        resource = ResourceContext(
            resource_type="BRANCH_DISTRICT",
            company_id=caller.company_id,
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )

        async def _run(db, _active_caller: CallerIdentity) -> dict[str, Any]:
            offices = await dist_service.list_crms_district_offices(db)
            return {"offices": [o.model_dump(mode="json") for o in offices]}

        return await execute_pdp_guarded_tool(
            actions=("org.configure", "employee.directory.view", "employee.view", "branch.summary.view"),
            resource=resource,
            prompt_summary="List district office mappings",
            handler=_run,
        )

    @mcp.tool()
    async def districts_list_available_field_officers() -> dict[str, Any]:
        """List active Field Officers not on approved leave today."""
        caller = get_mcp_caller()
        resource = ResourceContext(
            resource_type="FIELD_OFFICER",
            company_id=caller.company_id,
            sensitivity_class="PUBLIC_DIRECTORY",
        )

        async def _run(db, _active_caller: CallerIdentity) -> dict[str, Any]:
            officers = await dist_service.list_available_field_officers(db)
            return {"officers": [o.model_dump(mode="json") for o in officers]}

        return await execute_pdp_guarded_tool(
            actions=("employee.view", "employee.directory.view", "branch.summary.view"),
            resource=resource,
            prompt_summary="List available field officers",
            handler=_run,
        )

    @mcp.tool()
    async def crms_list_persona_catalogue() -> dict[str, Any]:
        """List CRMS 9-persona catalogue entries and grant authority rules."""
        caller = get_mcp_caller()
        resource = ResourceContext(
            resource_type="PERSONA_CATALOGUE",
            company_id=caller.company_id,
            sensitivity_class="INTERNAL",
            domain="governance",
        )

        async def _run(db, _active_caller: CallerIdentity) -> dict[str, Any]:
            personas = await dist_service.list_personas(db)
            return {
                "personas": [
                    {
                        "persona_id": str(p.persona_id),
                        "system_code": p.system_code,
                        "persona_code": p.persona_code,
                        "grantable_by": p.grantable_by,
                        "scope_type": p.scope_type,
                    }
                    for p in personas
                ]
            }

        return await execute_pdp_guarded_tool(
            actions=("user.administer", "role.mapping.manage", "employee.view"),
            resource=resource,
            prompt_summary="List CRMS persona catalogue",
            handler=_run,
        )

    @mcp.tool()
    async def districts_list_franchises() -> dict[str, Any]:
        """List franchises, agreements, and exclusive/non-exclusive territory districts."""
        caller = get_mcp_caller()
        resource = ResourceContext(
            resource_type="FRANCHISE",
            company_id=caller.company_id,
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )

        async def _run(db, _active_caller: CallerIdentity) -> dict[str, Any]:
            franchises = await dist_service.list_franchises(db)
            return {"franchises": [f.model_dump(mode="json") for f in franchises]}

        return await execute_pdp_guarded_tool(
            actions=("org.configure", "employee.lifecycle.manage", "operational.kpi.manage", "employee.view"),
            resource=resource,
            prompt_summary="List franchise agreements and territories",
            handler=_run,
        )
