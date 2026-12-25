"""MCP tools for Module H7 — Payroll Summaries & Self-Service Payslips."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from mcp.server.mcpserver import MCPServer
from sqlalchemy import select

from app.core.auth import CallerIdentity
from app.mcp.guardrails import execute_pdp_guarded_tool, get_mcp_caller
from app.models.h7_payroll import HrPayrollPeriods, HrPayrollRuns
from app.pdp.engine import ResourceContext
from app.services import payroll as payroll_service


def register_payroll_mcp_tools(mcp: MCPServer) -> None:
    """Register PDP-enforced Module H7 payroll tools on the FastMCP server."""

    @mcp.tool()
    async def payroll_get_my_payslips() -> dict[str, Any]:
        """List published payslip document references for the signed-in employee."""
        caller = get_mcp_caller()
        resource = ResourceContext(
            resource_type="PAYSLIP",
            company_id=caller.company_id,
            sensitivity_class="RESTRICTED_PAYROLL",
            owner_employee_id=caller.employee_id,
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            rows = await payroll_service.list_my_payslips(db, active_caller)
            return {
                "items": [
                    {
                        "payslip_id": str(r.payslip_id),
                        "payroll_result_id": str(r.payroll_result_id),
                        "document_id": str(r.document_id),
                        "published_at": r.published_at.isoformat(),
                    }
                    for r in rows
                ]
            }

        return await execute_pdp_guarded_tool(
            actions=("payslip.self", "self.view"),
            resource=resource,
            prompt_summary="List my published payslips",
            handler=_run,
        )

    @mcp.tool()
    async def payroll_get_run_summary(payroll_run_id: str, purpose: str) -> dict[str, Any]:
        """Read company payroll run status and totals (Financial Admin/CFO + purpose + MFA only)."""
        caller = get_mcp_caller()
        run_uuid = UUID(payroll_run_id)
        resource = ResourceContext(
            resource_type="PAYROLL_RUN",
            company_id=caller.company_id,
            sensitivity_class="RESTRICTED_PAYROLL",
            resource_id=run_uuid,
        )

        async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
            run = (
                await db.execute(
                    select(HrPayrollRuns)
                    .join(HrPayrollPeriods, HrPayrollPeriods.payroll_period_id == HrPayrollRuns.payroll_period_id)
                    .where(
                        HrPayrollRuns.payroll_run_id == run_uuid,
                        HrPayrollPeriods.company_id == active_caller.company_id,
                    )
                )
            ).scalar_one_or_none()
            if run is None:
                return {"found": False}
            return {
                "found": True,
                "payroll_run_id": str(run.payroll_run_id),
                "run_type": run.run_type,
                "run_status": run.run_status,
                "gross_total": str(run.gross_total) if run.gross_total is not None else None,
                "net_total": str(run.net_total) if run.net_total is not None else None,
                "currency_code": run.currency_code,
            }

        return await execute_pdp_guarded_tool(
            actions=("payroll.view",),
            resource=resource,
            prompt_summary=f"Inspect payroll run summary {payroll_run_id}",
            purpose=purpose,
            handler=_run,
        )
