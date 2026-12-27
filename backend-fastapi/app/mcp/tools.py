"""Bundled MCP tool orchestrator and governance policy inspector for BTP HRMS."""

from __future__ import annotations

from typing import Any, Literal

from mcp.server.mcpserver import MCPServer

from app.core.auth import CallerIdentity
from app.mcp.guardrails import execute_pdp_guarded_tool, get_mcp_caller, register_domain_mcp_tools
from app.mcp.tools_h12 import register_h12_mcp_tools
from app.mcp.tools_lifecycle import register_lifecycle_mcp_tools
from app.mcp.tools_org_emp import register_org_emp_mcp_tools
from app.mcp.tools_payroll import register_payroll_mcp_tools
from app.mcp.tools_performance import register_performance_mcp_tools
from app.mcp.tools_reporting import register_reporting_mcp_tools
from app.mcp.tools_talent import register_talent_mcp_tools
from app.mcp.tools_time import register_time_mcp_tools
from app.pdp.catalogue import SENSITIVITY_CLASSES
from app.pdp.engine import ResourceContext, evaluate_policy
from app.services import governance as governance_service


async def governance_explain_policy(
    action: str,
    resource_type: str,
    sensitivity_class: Literal[
        "PUBLIC_DIRECTORY",
        "INTERNAL",
        "CONFIDENTIAL",
        "RESTRICTED_PAYROLL",
        "RESTRICTED_MEDICAL",
        "RESTRICTED_LEGAL",
        "BOARD",
    ] = "INTERNAL",
    purpose: str | None = None,
) -> dict[str, Any]:
    """Explain whether the current caller would be allowed or denied by the PDP."""
    caller = get_mcp_caller()
    res = ResourceContext(
        resource_type=resource_type,
        company_id=caller.company_id,
        sensitivity_class=sensitivity_class,
    )
    verdict = evaluate_policy(caller, res, action, channel="AI", purpose=purpose)
    return {
        "decision": verdict.decision,
        "reason_code": verdict.reason_code,
        "detail": verdict.detail,
    }


async def resource_sensitivity_classes() -> dict[str, Any]:
    """Read-only sensitivity class catalogue."""
    return {
        code: {
            "requires_purpose": rule.requires_purpose,
            "requires_mfa_step_up": rule.requires_mfa_step_up,
        }
        for code, rule in SENSITIVITY_CLASSES.items()
    }


async def governance_list_policy_decisions(limit: int = 50) -> dict[str, Any]:
    """List recent PDP policy audit decisions scoped to caller company (audit roles only)."""
    caller = get_mcp_caller()
    bounded_limit = min(max(limit, 1), 100)
    resource = ResourceContext(
        resource_type="POLICY_DECISION_LOG",
        company_id=caller.company_id,
        sensitivity_class="INTERNAL",
        domain="governance",
    )

    async def _run(db, active_caller: CallerIdentity) -> dict[str, Any]:
        rows = await governance_service.list_policy_decisions(db, active_caller, limit=bounded_limit, offset=0)
        return {
            "items": [
                {
                    "decision_id": str(r.decision_id),
                    "action": r.action,
                    "resource_type": r.resource_type,
                    "decision": r.decision,
                    "reason_code": r.reason_code,
                    "channel": r.channel,
                }
                for r in rows
            ]
        }

    return await execute_pdp_guarded_tool(
        actions=("security.audit.view", "policy.test.run", "role.mapping.manage"),
        resource=resource,
        prompt_summary="List recent PDP policy decisions",
        handler=_run,
    )


def register_hrms_mcp_tools(mcp: MCPServer) -> None:
    """Register all PDP-enforced HRMS tools and resources on the FastMCP instance."""
    for registrar in (
        register_org_emp_mcp_tools,
        register_talent_mcp_tools,
        register_lifecycle_mcp_tools,
        register_time_mcp_tools,
        register_payroll_mcp_tools,
        register_performance_mcp_tools,
        register_reporting_mcp_tools,
        register_h12_mcp_tools,
    ):
        registrar(mcp)
    register_domain_mcp_tools(mcp, (governance_explain_policy, governance_list_policy_decisions))
    mcp.resource("hrms://policies/sensitivity-classes")(resource_sensitivity_classes)
