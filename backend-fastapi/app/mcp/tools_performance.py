"""MCP tools for Module H9 — KPIs, SOP Acknowledgements & Appraisals."""

from __future__ import annotations

from typing import Any

from mcp.server.mcpserver import MCPServer

from app.core.auth import CallerIdentity
from app.mcp.guardrails import execute_pdp_guarded_tool, get_mcp_caller
from app.pdp.engine import ResourceContext
from app.services import performance as perf_service


def register_performance_mcp_tools(mcp: MCPServer) -> None:
    """Register PDP-enforced Module H9 performance tools on the FastMCP server."""

    @mcp.tool()
    async def performance_list_kpis() -> dict[str, Any]:
        """List KPIs visible in the caller's company or department subtree."""
        caller = get_mcp_caller()
        resource = ResourceContext(
            resource_type="KPI",
            company_id=caller.company_id,
            sensitivity_class="INTERNAL",
            domain="governance",
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            kpis = await perf_service.list_kpis(db, active_caller)
            return {
                "items": [
                    {
                        "kpi_id": str(k.kpi_id),
                        "kpi_code": k.kpi_code,
                        "kpi_name": k.kpi_name,
                        "unit": k.unit,
                        "target_value": str(k.target_value),
                    }
                    for k in kpis
                ]
            }

        return await execute_pdp_guarded_tool(
            actions=("operational.kpi.manage", "employee.view", "org.performance.view"),
            resource=resource,
            prompt_summary="List KPI definitions",
            handler=_run,
        )

    @mcp.tool()
    async def performance_get_my_reviews(review_cycle_code: str | None = None) -> dict[str, Any]:
        """Read own self/shared performance reviews and pending SOP acknowledgements."""
        caller = get_mcp_caller()
        resource = ResourceContext(
            resource_type="PERFORMANCE_REVIEW",
            company_id=caller.company_id,
            sensitivity_class="CONFIDENTIAL",
            owner_employee_id=caller.employee_id,
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            reviews = await perf_service.list_visible_reviews(
                db, active_caller, employee_id=active_caller.employee_id, review_cycle_code=review_cycle_code
            )
            pending_sops = await perf_service.list_pending_sops_for_employee(db, active_caller)
            return {
                "reviews": [
                    {
                        "review_id": str(r.review_id),
                        "review_cycle_code": r.review_cycle_code,
                        "reviewer_type": r.reviewer_type,
                        "rating": r.rating,
                        "review_status": r.review_status,
                    }
                    for r in reviews
                ],
                "pending_sops": [
                    {"sop_publication_id": str(s.sop_publication_id), "title": s.title}
                    for s in pending_sops
                ],
            }

        return await execute_pdp_guarded_tool(
            actions=("review.self", "self.view"),
            resource=resource,
            prompt_summary="Read my performance reviews and pending SOPs",
            handler=_run,
        )
