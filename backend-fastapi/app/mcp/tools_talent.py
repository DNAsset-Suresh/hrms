"""MCP tools for Module H3 – Talent & Onboarding (no AI candidate scoring)."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from mcp.server.mcpserver import MCPServer
from sqlalchemy import select

from app.core.auth import CallerIdentity
from app.mcp.guardrails import execute_pdp_guarded_tool, get_mcp_caller
from app.models.h3_talent import HrChecklistItems, HrChecklists
from app.pdp.engine import ResourceContext
from app.services import onboarding as onboarding_service
from app.services import talent as talent_service


def register_talent_mcp_tools(mcp: MCPServer) -> None:
    """Register PDP-gated recruitment and onboarding MCP tools."""

    @mcp.tool()
    async def talent_list_requisitions() -> dict[str, Any]:
        """List hiring requisitions visible within caller's branch/company scope."""
        caller = get_mcp_caller()
        resource = ResourceContext(
            resource_type="REQUISITION",
            company_id=caller.company_id,
            sensitivity_class="PUBLIC_DIRECTORY",
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            rows = await talent_service.list_requisitions(db, active_caller)
            return {
                "items": [
                    {
                        "requisition_id": str(r.requisition_id),
                        "requisition_reference": r.requisition_reference,
                        "headcount": r.headcount,
                        "reason": r.reason,
                        "requisition_status": r.requisition_status,
                    }
                    for r in rows
                ]
            }

        return await execute_pdp_guarded_tool(
            actions=("recruitment.manage", "employee.view"),
            resource=resource,
            prompt_summary="List hiring requisitions",
            handler=_run,
        )

    @mcp.tool()
    async def onboarding_get_checklist_status(employee_id: str) -> dict[str, Any]:
        """Read onboarding checklist item completion status for an employee."""
        caller = get_mcp_caller()
        target_emp = UUID(employee_id)
        is_self = caller.employee_id == target_emp
        resource = ResourceContext(
            resource_type="ONBOARDING_CHECKLIST",
            company_id=caller.company_id,
            sensitivity_class="CONFIDENTIAL",
            owner_employee_id=target_emp,
        )

        async def _run(db, _active_caller: CallerIdentity) -> dict[str, Any]:
            checklists = (
                await db.execute(select(HrChecklists).where(HrChecklists.employee_id == target_emp))
            ).scalars().all()
            out = []
            for ch in checklists:
                items = (
                    await db.execute(
                        select(HrChecklistItems).where(HrChecklistItems.checklist_id == ch.checklist_id)
                    )
                ).scalars().all()
                out.append({
                    "checklist_id": str(ch.checklist_id),
                    "checklist_status": ch.checklist_status,
                    "items": [
                        {"item_code": i.item_code, "item_status": i.item_status}
                        for i in items
                    ],
                })
            return {"checklists": out}

        return await execute_pdp_guarded_tool(
            actions=("self.view",) if is_self else ("onboarding.manage",),
            resource=resource,
            prompt_summary=f"Get onboarding checklist status for {employee_id}",
            handler=_run,
        )

    @mcp.tool()
    async def onboarding_list_probation_alerts() -> dict[str, Any]:
        """List employees approaching T-30d, T-7d, or overdue probation review."""
        caller = get_mcp_caller()
        resource = ResourceContext(
            resource_type="PROBATION_ALERT",
            company_id=caller.company_id,
            sensitivity_class="CONFIDENTIAL",
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            alerts = await onboarding_service.list_probation_alerts(db, active_caller.company_id)
            return {"alerts": [a.model_dump(mode="json") for a in alerts]}

        return await execute_pdp_guarded_tool(
            actions=("onboarding.manage", "employee.lifecycle.manage"),
            resource=resource,
            prompt_summary="List probation alerts",
            handler=_run,
        )
