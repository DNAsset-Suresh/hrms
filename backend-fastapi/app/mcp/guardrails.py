"""MCP caller-identity guardrails, PDP enforcement, PII redaction & AI interaction logging."""

from __future__ import annotations

# @nist ac-3 "Caller-identity MCP tool access enforcement (channel='AI')"
# @nist si-10 "Prompt & response PII/salary redaction before audit logging"
# @nist au-2 "Audited AI tool invocations linked to hr_policy_decisions"
import functools
import re
from collections.abc import Awaitable, Callable
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import date
from typing import Any
from uuid import UUID

from mcp.server.mcpserver import MCPServer
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import AppError, ForbiddenError, UnauthorizedError, ValidationAppError
from app.core.logging import get_correlation_id, get_logger, redact_text
from app.db.session import get_session_maker
from app.models.h10_governance import HrAiInteractions
from app.pdp.catalogue import HIGH_IMPACT_ACTIONS
from app.pdp.engine import PdpDecisionResult, ResourceContext, evaluate_policy, record_policy_decision
from app.pdp.rls import apply_caller_rls_context

_mcp_caller_var: ContextVar[CallerIdentity | None] = ContextVar("mcp_caller", default=None)
_mcp_session_ref_var: ContextVar[str] = ContextVar("mcp_session_ref", default="mcp-stateless")
logger = get_logger(__name__)

_CURRENCY_PATTERN = re.compile(r"(?:₹|INR\s?)\s?[\d,]+(?:\.\d{1,2})?", re.IGNORECASE)
_BANK_ACCOUNT_PATTERN = re.compile(r"\b\d{9,18}\b")
_EMAIL_PATTERN = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")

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
    """Redact statutory IDs, emails, bank account numbers, and salary amounts from AI prompts/summaries."""
    if not text:
        return text
    step1 = redact_text(text)
    step2 = _CURRENCY_PATTERN.sub("[REDACTED_AMOUNT]", step1)
    step3 = _EMAIL_PATTERN.sub("[REDACTED_EMAIL]", step2)
    return _BANK_ACCOUNT_PATTERN.sub("[REDACTED_NUMBER]", step3)


def parse_mcp_uuid(raw: str, field: str) -> UUID:
    """Parse a UUID string or raise a typed 422 ValidationAppError without leaking traces."""
    try:
        return UUID(raw)
    except (TypeError, ValueError) as exc:
        raise ValidationAppError(f"Invalid UUID for '{field}'.") from exc


def parse_mcp_date(raw: str, field: str) -> date:
    """Parse an ISO YYYY-MM-DD string or raise a typed 422 ValidationAppError."""
    try:
        return date.fromisoformat(raw)
    except (TypeError, ValueError) as exc:
        raise ValidationAppError(f"Invalid ISO date for '{field}'.") from exc


def _format_pydantic_error(exc: PydanticValidationError) -> str:
    errors = exc.errors()
    if not errors:
        return "Request validation failed."
    first = errors[0]
    loc = ".".join(str(part) for part in first.get("loc", ()) if part)
    msg = str(first.get("msg", "Invalid input."))
    return f"{loc}: {msg}" if loc else msg


def mcp_safe_tool(fn: Callable[..., Awaitable[dict[str, Any]]]) -> Callable[..., Awaitable[dict[str, Any]]]:
    """Convert pre-execution MCP ValidationAppError/Pydantic errors into structured denials."""

    @functools.wraps(fn)
    async def _wrapper(*args: Any, **kwargs: Any) -> dict[str, Any]:
        try:
            return await fn(*args, **kwargs)
        except ValidationAppError as exc:
            return {
                "allowed": False,
                "decision": "DENY",
                "reason_code": exc.code,
                "message": redact_ai_text(exc.message),
            }
        except PydanticValidationError as exc:
            return {
                "allowed": False,
                "decision": "DENY",
                "reason_code": "VALIDATION_ERROR",
                "message": redact_ai_text(_format_pydantic_error(exc)),
            }

    return _wrapper


def register_domain_mcp_tools(
    mcp: MCPServer, tools: tuple[Callable[..., Awaitable[dict[str, Any]]], ...]
) -> None:
    """Wrap domain MCP tools with structured validation error handling and register them."""
    for tool_fn in tools:
        mcp.add_tool(mcp_safe_tool(tool_fn))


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
            "company_id": str(resource.company_id),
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


def _evaluate_candidate_actions(
    caller: CallerIdentity,
    resource: ResourceContext,
    actions: tuple[str, ...],
    *,
    purpose: str | None,
    high_impact: bool,
) -> tuple[str, PdpDecisionResult]:
    """Evaluate primary action under channel='AI', falling back across aliases until ALLOW."""
    primary_action = actions[0]
    if high_impact and primary_action not in HIGH_IMPACT_ACTIONS:
        return primary_action, evaluate_policy(
            caller, resource, "payroll.finalize", channel="AI", purpose=purpose
        )

    result = evaluate_policy(caller, resource, primary_action, channel="AI", purpose=purpose)
    if result.decision == "ALLOW" or len(actions) <= 1:
        return primary_action, result

    for candidate in actions[1:]:
        candidate_res = evaluate_policy(caller, resource, candidate, channel="AI", purpose=purpose)
        if candidate_res.decision == "ALLOW":
            return candidate, candidate_res
    return primary_action, result


async def _audit_and_build_denial(
    db: AsyncSession,
    *,
    caller: CallerIdentity,
    prompt_summary: str,
    effective_action: str,
    resource: ResourceContext,
    result: PdpDecisionResult,
    reason_code: str,
    message: str,
    guidance: str | None = None,
    commit: bool = True,
) -> dict[str, Any]:
    """Log redacted denial to hr_ai_interactions and return structured non-leaking payload."""
    safe_message = redact_ai_text(message)
    denial: dict[str, Any] = {
        "allowed": False,
        "decision": "DENY",
        "reason_code": reason_code,
        "decision_id": str(result.decision_id),
        "message": safe_message,
    }
    if guidance is not None:
        denial["guidance"] = guidance
    await _log_ai_interaction(
        db,
        caller=caller,
        prompt_summary=prompt_summary,
        resolved_action=effective_action,
        resource=resource,
        result=result,
        response_summary=safe_message,
    )
    if commit:
        await db.commit()
    return denial


async def _handle_tool_exception(
    db: AsyncSession,
    exc: Exception,
    *,
    caller: CallerIdentity,
    resource: ResourceContext,
    effective_action: str,
    prompt_summary: str,
    result: PdpDecisionResult,
    commit: bool,
) -> dict[str, Any]:
    if isinstance(exc, AppError):
        msg = f"Denied ({exc.code}): {exc.message}" if isinstance(exc, ForbiddenError) else exc.message
        code = exc.code
    elif isinstance(exc, PydanticValidationError):
        msg = _format_pydantic_error(exc)
        code = "VALIDATION_ERROR"
    else:
        await db.rollback()
        logger.exception("Unhandled error executing MCP tool action=%s", effective_action)
        return {
            "allowed": False,
            "decision": "DENY",
            "reason_code": "INTERNAL_ERROR",
            "decision_id": str(result.decision_id),
            "message": "An internal error occurred.",
        }
    return await _audit_and_build_denial(
        db,
        caller=caller,
        prompt_summary=prompt_summary,
        effective_action=effective_action,
        resource=resource,
        result=result,
        reason_code=code,
        message=msg,
        commit=commit,
    )


async def _execute_permitted_handler(
    db: AsyncSession,
    *,
    caller: CallerIdentity,
    resource: ResourceContext,
    effective_action: str,
    prompt_summary: str,
    result: PdpDecisionResult,
    handler: Callable[[AsyncSession, CallerIdentity], Awaitable[dict[str, Any]]],
    commit: bool,
) -> dict[str, Any]:
    await apply_caller_rls_context(db, caller)
    try:
        data = await handler(db, caller)
    except Exception as exc:
        if isinstance(exc, UnauthorizedError):
            raise
        return await _handle_tool_exception(
            db,
            exc,
            caller=caller,
            resource=resource,
            effective_action=effective_action,
            prompt_summary=prompt_summary,
            result=result,
            commit=commit,
        )

    await _log_ai_interaction(
        db,
        caller=caller,
        prompt_summary=prompt_summary,
        resolved_action=effective_action,
        resource=resource,
        result=result,
        response_summary=f"Returned {resource.resource_type} result.",
    )
    if commit:
        await db.commit()
    return {"allowed": True, "decision_id": str(result.decision_id), "data": data}


async def _run_guarded_in_session(
    db: AsyncSession,
    *,
    caller: CallerIdentity,
    resource: ResourceContext,
    effective_action: str,
    purpose: str | None,
    prompt_summary: str,
    result: PdpDecisionResult,
    handler: Callable[[AsyncSession, CallerIdentity], Awaitable[dict[str, Any]]],
    commit: bool,
) -> dict[str, Any]:
    await record_policy_decision(
        db,
        caller=caller,
        resource=resource,
        action=effective_action,
        channel="AI",
        purpose=purpose,
        result=result,
    )
    if result.decision != "ALLOW":
        denial = build_denial_response(effective_action, result)
        return await _audit_and_build_denial(
            db,
            caller=caller,
            prompt_summary=prompt_summary,
            effective_action=effective_action,
            resource=resource,
            result=result,
            reason_code=denial["reason_code"],
            message=denial["message"],
            guidance=denial.get("guidance"),
            commit=commit,
        )

    return await _execute_permitted_handler(
        db,
        caller=caller,
        resource=resource,
        effective_action=effective_action,
        prompt_summary=prompt_summary,
        result=result,
        handler=handler,
        commit=commit,
    )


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
    commit: bool = True,
) -> dict[str, Any]:
    """Enforce caller identity, 6-step PDP (channel='AI'), RLS, and redacted AI audit logging."""
    active_caller = caller or get_mcp_caller()
    effective_action, result = _evaluate_candidate_actions(
        active_caller,
        resource,
        actions,
        purpose=purpose,
        high_impact=high_impact,
    )
    kwargs: dict[str, Any] = {
        "caller": active_caller,
        "resource": resource,
        "effective_action": effective_action,
        "purpose": purpose,
        "prompt_summary": prompt_summary,
        "result": result,
        "handler": handler,
        "commit": commit,
    }
    if session is not None:
        return await _run_guarded_in_session(session, **kwargs)
    async with get_session_maker()() as new_session:
        return await _run_guarded_in_session(new_session, **kwargs)
