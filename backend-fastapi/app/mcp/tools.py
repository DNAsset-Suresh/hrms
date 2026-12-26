"""Bundled MCP tool orchestrator and governance policy inspector for BTP HRMS."""

from __future__ import annotations

from typing import Any, Literal

from mcp.server.mcpserver import MCPServer

from app.mcp.guardrails import get_mcp_caller, register_domain_mcp_tools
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
    register_domain_mcp_tools(mcp, (governance_explain_policy,))
    mcp.resource("hrms://policies/sensitivity-classes")(resource_sensitivity_classes)
