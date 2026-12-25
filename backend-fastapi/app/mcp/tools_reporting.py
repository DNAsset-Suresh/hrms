"""MCP tools for Module H11 – HR Reporting & Consolidated Analytics."""

from __future__ import annotations

from datetime import date
from typing import Any

from mcp.server.mcpserver import MCPServer

from app.core.auth import CallerIdentity
from app.mcp.guardrails import execute_pdp_guarded_tool, get_mcp_caller
from app.pdp.engine import ResourceContext
from app.schemas.reporting import ExecutiveSummaryRequest, MetricCode, ReportingQueryRequest
from app.services import reporting as reporting_service


def register_reporting_mcp_tools(mcp: MCPServer) -> None:
    """Register PDP-gated HR reporting MCP tools enforcing group_size >= 5."""

    @mcp.tool()
    async def reporting_get_workforce_metrics(
        metric_code: MetricCode,
        from_date: str,
        to_date: str,
        consolidated: bool = True,
    ) -> dict[str, Any]:
        """Query aggregated workforce metrics (<=366 days, consolidated group_size >= 5)."""
        caller = get_mcp_caller()
        is_payroll_metric = metric_code in reporting_service.PAYROLL_METRICS
        resource = ResourceContext(
            resource_type="PAYROLL_REPORT" if is_payroll_metric else "REPORTING_PROJECTION",
            company_id=caller.company_id,
            sensitivity_class="RESTRICTED_PAYROLL" if is_payroll_metric else "INTERNAL",
            aggregation_level="consolidated",
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            req = ReportingQueryRequest(
                metric_code=metric_code,
                from_date=date.fromisoformat(from_date),
                to_date=date.fromisoformat(to_date),
                consolidated=consolidated,
            )
            res = await reporting_service.query_workforce_metrics(db, active_caller, req)
            return res.model_dump(mode="json")

        actions = (
            ("payroll.cost.view",)
            if is_payroll_metric
            else ("hr.dashboard.view", "branch.summary.view", "org.performance.view", "employee.view")
        )
        return await execute_pdp_guarded_tool(
            actions=actions,
            resource=resource,
            prompt_summary=f"Query {metric_code} metrics from {from_date} to {to_date}",
            purpose="Workforce reporting query" if is_payroll_metric else None,
            handler=_run,
        )

    @mcp.tool()
    async def reporting_get_executive_summary(from_date: str, to_date: str) -> dict[str, Any]:
        """Return consolidated role-scoped executive summary metrics (group_size >= 5)."""
        caller = get_mcp_caller()
        resource = ResourceContext(
            resource_type="REPORTING_PROJECTION",
            company_id=caller.company_id,
            sensitivity_class="INTERNAL",
            aggregation_level="consolidated",
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            req = ExecutiveSummaryRequest(
                from_date=date.fromisoformat(from_date),
                to_date=date.fromisoformat(to_date),
            )
            res = await reporting_service.get_executive_summary(db, active_caller, req)
            return res.model_dump(mode="json")

        return await execute_pdp_guarded_tool(
            actions=("hr.dashboard.view", "branch.summary.view", "org.performance.view", "payroll.cost.view"),
            resource=resource,
            prompt_summary=f"Get executive summary from {from_date} to {to_date}",
            handler=_run,
        )
