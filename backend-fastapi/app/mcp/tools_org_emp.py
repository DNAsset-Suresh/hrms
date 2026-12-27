"""MCP tools for Modules H1 & H2 — Organisation Structure & Employee Profiles."""

from __future__ import annotations

from typing import Any, Literal

from mcp.server.mcpserver import MCPServer

from app.core.auth import CallerIdentity
from app.mcp.guardrails import (
    execute_pdp_guarded_tool,
    get_mcp_caller,
    parse_mcp_uuid,
    register_domain_mcp_tools,
)
from app.pdp.engine import ResourceContext
from app.schemas.employees import SelfContactCreate
from app.services import employee as emp_service
from app.services import organisation as org_service


async def org_list_branches() -> dict[str, Any]:
    """List active branches in the caller's company (directory scope)."""
    caller = get_mcp_caller()
    resource = ResourceContext(
        resource_type="BRANCH",
        company_id=caller.company_id,
        sensitivity_class="PUBLIC_DIRECTORY",
        domain="config",
    )

    async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
        branches = await org_service.list_branches(db, active_caller.company_id)
        if "BRANCH_MANAGER" in active_caller.roles and "HR_ADMIN" not in active_caller.roles:
            branches = [b for b in branches if b.branch_id in active_caller.assigned_branch_ids]
        return {
            "branches": [
                {
                    "branch_id": str(b.branch_id),
                    "company_id": str(b.company_id),
                    "office_id": str(b.office_id),
                    "branch_code": b.branch_code,
                    "branch_name": b.branch_name,
                    "is_head_office": b.is_head_office,
                    "reporting_pattern": b.reporting_pattern,
                    "branch_status": b.branch_status,
                }
                for b in branches
            ]
        }

    return await execute_pdp_guarded_tool(
        actions=("org.configure", "employee.directory.view", "employee.view", "branch.summary.view"),
        resource=resource,
        prompt_summary="List organisation branches",
        handler=_run,
    )


async def org_get_chart() -> dict[str, Any]:
    """Return directory-only org chart nodes and solid/dotted reporting edges."""
    caller = get_mcp_caller()
    resource = ResourceContext(
        resource_type="ORG_CHART",
        company_id=caller.company_id,
        sensitivity_class="PUBLIC_DIRECTORY",
        aggregation_level="consolidated",
    )

    async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
        chart = await org_service.get_org_chart(db, active_caller)
        return chart.model_dump(mode="json")

    return await execute_pdp_guarded_tool(
        actions=("employee.directory.view", "employee.view", "org.performance.view", "org.configure"),
        resource=resource,
        prompt_summary="Get organisation chart",
        handler=_run,
    )


async def employee_get_profile(employee_id: str) -> dict[str, Any]:
    """Read an employee's permitted profile (masked statutory IDs, no raw DOB/bank)."""
    caller = get_mcp_caller()
    target_id = parse_mcp_uuid(employee_id, "employee_id")
    is_self = caller.employee_id == target_id
    resource = ResourceContext(
        resource_type="EMPLOYEE",
        company_id=caller.company_id,
        sensitivity_class="CONFIDENTIAL",
        resource_id=target_id,
        owner_employee_id=target_id,
    )

    async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
        profile = await emp_service.get_employee_profile(db, active_caller, target_id)
        return profile.model_dump(mode="json")

    return await execute_pdp_guarded_tool(
        actions=("self.view",) if is_self else ("employee.view",),
        resource=resource,
        prompt_summary=f"Read employee profile {employee_id}",
        handler=_run,
    )


async def employee_list_statutory_masked(employee_id: str) -> dict[str, Any]:
    """List masked statutory identifiers (PAN/UAN/ESI) for an employee."""
    caller = get_mcp_caller()
    target_id = parse_mcp_uuid(employee_id, "employee_id")
    is_self = caller.employee_id == target_id
    resource = ResourceContext(
        resource_type="STATUTORY_ID_MASKED",
        company_id=caller.company_id,
        sensitivity_class="CONFIDENTIAL",
        resource_id=target_id,
        owner_employee_id=target_id,
    )

    async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
        rows = await emp_service.list_masked_statutory_ids(db, active_caller, target_id)
        return {"items": [{"id_type": r.id_type, "masked_value": r.masked_value} for r in rows]}

    return await execute_pdp_guarded_tool(
        actions=("self.view",) if is_self else ("employee.view",),
        resource=resource,
        prompt_summary=f"List masked statutory IDs for {employee_id}",
        handler=_run,
    )


async def me_add_contact(
    contact_type: Literal["EMERGENCY", "PERSONAL_EMAIL", "PERSONAL_MOBILE", "ADDRESS"],
    value: str,
    name: str | None = None,
    relationship: str | None = None,
) -> dict[str, Any]:
    """Self-service direct update to add a personal or emergency contact (max 3 emergency)."""
    caller = get_mcp_caller()
    resource = ResourceContext(
        resource_type="SELF_CONTACT",
        company_id=caller.company_id,
        sensitivity_class="CONFIDENTIAL",
        owner_employee_id=caller.employee_id,
    )

    async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
        created = await emp_service.add_self_contact(
            db,
            active_caller,
            SelfContactCreate(
                contact_type=contact_type,
                name=name,
                relationship=relationship,
                value=value,
            ),
        )
        return created.model_dump(mode="json")

    return await execute_pdp_guarded_tool(
        actions=("self.update",),
        resource=resource,
        prompt_summary=f"Add self-service {contact_type} contact",
        handler=_run,
    )


async def employees_directory_options(search: str | None = None, limit: int = 50) -> dict[str, Any]:
    """List company work-directory options (PUBLIC_DIRECTORY only; zero PII/salary fields)."""
    caller = get_mcp_caller()
    bounded_limit = min(max(limit, 1), 100)
    resource = ResourceContext(
        resource_type="EMPLOYEE",
        company_id=caller.company_id,
        sensitivity_class="PUBLIC_DIRECTORY",
        owner_employee_id=caller.employee_id,
        branch_id=caller.assigned_branch_ids[0] if caller.assigned_branch_ids else None,
        department_id=caller.department_subtree_ids[0] if caller.department_subtree_ids else None,
        team_id=caller.team_ids[0] if caller.team_ids else None,
    )

    async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
        rows = await emp_service.list_employees(
            db, active_caller, search=search, view="options", limit=bounded_limit, offset=0
        )
        return {"items": [r.model_dump(mode="json") for r in rows]}

    return await execute_pdp_guarded_tool(
        actions=("employee.directory.view", "employee.view", "employee.lifecycle.manage", "self.view"),
        resource=resource,
        prompt_summary="List public directory employee options",
        handler=_run,
    )


def register_org_emp_mcp_tools(mcp: MCPServer) -> None:
    """Register PDP-enforced Module H1 & H2 MCP tools."""
    register_domain_mcp_tools(
        mcp,
        (
            org_list_branches,
            org_get_chart,
            employee_get_profile,
            employees_directory_options,
            employee_list_statutory_masked,
            me_add_contact,
        ),
    )
