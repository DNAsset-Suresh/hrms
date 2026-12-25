"""MCP caller-identity guardrails, PDP enforcement, PII redaction & AI interaction logging."""

from __future__ import annotations

# @nist ac-3 "Caller-identity MCP tool access enforcement (channel='AI')"
# @nist si-10 "Prompt & response PII/salary redaction before audit logging"
# @nist au-2 "Audited AI tool invocations linked to hr_policy_decisions"
import re
from collections.abc import Awaitable, Callable
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import AppError, ForbiddenError, UnauthorizedError
from app.core.logging import get_correlation_id, redact_text
from app.db.session import apply_rls_context, get_session_maker
from app.models.h10_governance import HrAiInteractions
from app.pdp.catalogue import HIGH_IMPACT_ACTIONS
from app.pdp.engine import PdpDecisionResult, ResourceContext, evaluate_policy, record_policy_decision

_mcp_caller_var: ContextVar[CallerIdentity | None] = ContextVar("mcp_caller", default=None)
_mcp_session_ref_var: ContextVar[str] = ContextVar("mcp_session_ref", default="mcp-stateless")

_CURRENCY_PATTERN = re.compile(r"(?:₹|INR\s?)\s?[\d,]+(?:\.\d{1,2})?", re.IGNORECASE)
_BANK_ACCOUNT_PATTERN = re.compile(r"\b\d{9,18}\b")

HIGH_IMPACT_UI_GUIDANCE: dict[str, str] = {
    "payroll.finalize": "Use HR-SCR-11 (Payroll) with Financial Administrator or CFO + step-up MFA.",
    "employee.terminate": "Use HR-SCR-08 (Lifecycle & Separation) with HR Administrator approval.",
    "employee.salary.modify": "Use HR-SCR-11 (Compensation & Salary Structures) with Financial Administrator approval.",
}


def get_mcp_caller() -> CallerIdentity:
    """Return the authenticated CallerIdentity for the active MCP call or fail closed."""
    caller = _mcp_caller_var.get()
    if caller is None:
        raise UnauthorizedError("MCP tool execution requires an authenticated caller identity.")
    return caller


@contextmanager
def bind_mcp_caller(caller: CallerIdentity, *, session_ref: str = "mcp-stateless"):
    """Bind caller identity and MCP session reference for the duration of an MCP request."""
    tok_caller = _mcp_caller_var.set(caller)
    tok_sess = _mcp_session_ref_var.set(session_ref[:80])
    try:
        yield
    finally:
        _mcp_caller_var.reset(tok_caller)
        _mcp_session_ref_var.reset(tok_sess)


def redact_ai_text(text: str) -> str:
    """Redact statutory IDs, bank account numbers, and salary amounts from AI prompts/summaries."""
    if not text:
        return text
    step1 = redact_text(text)
    step2 = _CURRENCY_PATTERN.sub("[REDACTED_AMOUNT]", step1)
    return _BANK_ACCOUNT_PATTERN.sub("[REDACTED_NUMBER]", step2)


def build_denial_response(action: str, result: PdpDecisionResult) -> dict[str, Any]:
    """Return structured denial naming only reason class without leaking restricted records."""
    response: dict[str, Any] = {
        "allowed": False,
        "decision": "DENY",
        "reason_code": result.reason_code,
        "decision_id": str(result.decision_id),
        "message": f"Denied ({result.reason_code}): {result.detail}",
    }
    if result.reason_code == "HIGH_IMPACT_ACTION":
        response["guidance"] = HIGH_IMPACT_UI_GUIDANCE.get(
            action,
            "Complete this high-impact action through the authorised HRMS web interface.",
        )
    return response


async def _log_ai_interaction(
    session: AsyncSession,
    *,
    caller: CallerIdentity,
    prompt_summary: str,
    resolved_action: str,
    resource: ResourceContext,
    result: PdpDecisionResult,
    response_summary: str,
) -> None:
    """Persist redacted prompt, decision reference, and summary into hr_ai_interactions."""
    interaction = HrAiInteractions(
        user_id=caller.user_id,
        session_ref=_mcp_session_ref_var.get() or get_correlation_id(),
        prompt_redacted=redact_ai_text(prompt_summary),
        resolved_action=resolved_action,
        resolved_resources={
            "resource_type": resource.resource_type,
            "resource_id": str(resource.resource_id) if resource.resource_id else None,
            "branch_id": str(resource.branch_id) if resource.branch_id else None,
            "sensitivity_class": resource.sensitivity_class,
        },
        decision=result.decision,
        reason_code=result.reason_code,
        decision_ids=[str(result.decision_id)],
        response_summary=redact_ai_text(response_summary),
    )
    session.add(interaction)


async def execute_pdp_guarded_tool(
    *,
    actions: tuple[str, ...],
    resource: ResourceContext,
    prompt_summary: str,
    purpose: str | None = None,
    handler: Callable[[AsyncSession, CallerIdentity], Awaitable[dict[str, Any]]],
    session: AsyncSession | None = None,
    caller: CallerIdentity | None = None,
    high_impact: bool = False,
) -> dict[str, Any]:
    """Enforce caller identity, 6-step PDP (channel='AI'), RLS, and redacted AI audit logging."""
    active_caller = caller or get_mcp_caller()
    primary_action = actions[0]
    effective_action = primary_action

    # Evaluate PDP under channel='AI' (automatically blocks HIGH_IMPACT_ACTIONS).
    if high_impact and primary_action not in HIGH_IMPACT_ACTIONS:
        result = evaluate_policy(active_caller, resource, "payroll.finalize", channel="AI", purpose=purpose)
    else:
        result = evaluate_policy(active_caller, resource, primary_action, channel="AI", purpose=purpose)
        if result.decision != "ALLOW" and len(actions) > 1:
            for candidate in actions[1:]:
                candidate_res = evaluate_policy(active_caller, resource, candidate, channel="AI", purpose=purpose)
                if candidate_res.decision == "ALLOW":
                    effective_action = candidate
                    result = candidate_res
                    break

    async def _run_in_session(db: AsyncSession) -> dict[str, Any]:
        await record_policy_decision(
            db,
            caller=active_caller,
            resource=resource,
            action=effective_action,
            channel="AI",
            purpose=purpose,
            result=result,
        )

        if result.decision != "ALLOW":
            denial = build_denial_response(effective_action, result)
            await _log_ai_interaction(
                db,
                caller=active_caller,
                prompt_summary=prompt_summary,
                resolved_action=effective_action,
                resource=resource,
                result=result,
                response_summary=denial["message"],
            )
            await db.commit()
            return denial

        await apply_rls_context(
            db,
            company_id=active_caller.company_id,
            branch_ids=list(active_caller.assigned_branch_ids) if active_caller.assigned_branch_ids else None,
        )
        try:
            data = await handler(db, active_caller)
        except ForbiddenError as exc:
            denial = {
                "allowed": False,
                "decision": "DENY",
                "reason_code": exc.code,
                "decision_id": str(result.decision_id),
                "message": f"Denied ({exc.code}): {exc.message}",
            }
            await _log_ai_interaction(
                db,
                caller=active_caller,
                prompt_summary=prompt_summary,
                resolved_action=effective_action,
                resource=resource,
                result=result,
                response_summary=denial["message"],
            )
            await db.commit()
            return denial
        except AppError as exc:
            return {
                "allowed": False,
                "decision": "DENY",
                "reason_code": exc.code,
                "decision_id": str(result.decision_id),
                "message": exc.message,
            }

        await _log_ai_interaction(
            db,
            caller=active_caller,
            prompt_summary=prompt_summary,
            resolved_action=effective_action,
            resource=resource,
            result=result,
            response_summary=f"Returned {resource.resource_type} result.",
        )
        await db.commit()
        return {"allowed": True, "decision_id": str(result.decision_id), "data": data}

    if session is not None:
        return await _run_in_session(session)

    async with get_session_maker()() as new_session:
        return await _run_in_session(new_session)
