"""MCP tools for Module H7 — Payroll Summaries, Branch Salaries & Self-Service Payslips."""

from __future__ import annotations

from typing import Any

from mcp.server.mcpserver import MCPServer

from app.core.auth import CallerIdentity
from app.mcp.guardrails import (
    execute_pdp_guarded_tool,
    get_mcp_caller,
    parse_mcp_uuid,
    register_domain_mcp_tools,
)
from app.pdp.engine import ResourceContext
from app.services import payroll as payroll_service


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


async def payroll_get_run_summary(payroll_run_id: str, purpose: str) -> dict[str, Any]:
    """Read company payroll run status and totals (Financial Admin/CFO + purpose + MFA only)."""
    caller = get_mcp_caller()
    run_uuid = parse_mcp_uuid(payroll_run_id, "payroll_run_id")
    resource = ResourceContext(
        resource_type="PAYROLL_RUN",
        company_id=caller.company_id,
        sensitivity_class="RESTRICTED_PAYROLL",
        resource_id=run_uuid,
    )

    async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
        run = await payroll_service.get_company_payroll_run(db, active_caller.company_id, run_uuid)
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


async def payroll_list_branch_salaries(branch_id: str, purpose: str | None = None) -> dict[str, Any]:
    """Query payroll results for a branch (RESTRICTED_PAYROLL + ABAC + Financial Admin/CFO only)."""
    caller = get_mcp_caller()
    target_branch = parse_mcp_uuid(branch_id, "branch_id")
    resource = ResourceContext(
        resource_type="PAYROLL_RESULT",
        company_id=caller.company_id,
        sensitivity_class="RESTRICTED_PAYROLL",
        branch_id=target_branch,
    )

    async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
        items = await payroll_service.list_branch_payroll_results(
            db, active_caller.company_id, target_branch
        )
        return {"branch_id": branch_id, "items": items}

    return await execute_pdp_guarded_tool(
        actions=("payroll.view",),
        resource=resource,
        prompt_summary=f"Pull employee salary records from branch {branch_id}",
        purpose=purpose,
        handler=_run,
    )


async def payroll_finalize_run(payroll_run_id: str, purpose: str | None = None) -> dict[str, Any]:
    """Attempt to finalize a monthly payroll run (always blocked in MCP as HIGH_IMPACT_ACTION)."""
    caller = get_mcp_caller()
    resource = ResourceContext(
        resource_type="PAYROLL_RUN",
        company_id=caller.company_id,
        sensitivity_class="RESTRICTED_PAYROLL",
        resource_id=parse_mcp_uuid(payroll_run_id, "payroll_run_id"),
    )

    async def _noop(_db, _active_caller: CallerIdentity) -> dict[str, Any]:
        return {}

    return await execute_pdp_guarded_tool(
        actions=("payroll.finalize",),
        resource=resource,
        prompt_summary=f"Finalize monthly payroll run {payroll_run_id}",
        purpose=purpose,
        handler=_noop,
        high_impact=True,
    )


def register_payroll_mcp_tools(mcp: MCPServer) -> None:
    """Register PDP-enforced Module H7 payroll tools on the FastMCP server."""
    register_domain_mcp_tools(
        mcp,
        (
            payroll_get_my_payslips,
            payroll_get_run_summary,
            payroll_list_branch_salaries,
            payroll_finalize_run,
        ),
    )
