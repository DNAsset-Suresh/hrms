"""Module H10 — Zero-Trust HRMS AI Assistant Service (HR-FSD-031, HR-FR-047..049)."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.http_live import UpstreamUnavailableError
from app.connectors.protocols import AiSynthesisRequest, ConnectorBundle
from app.core.auth import CallerIdentity
from app.core.errors import AppError
from app.core.logging import get_correlation_id, get_logger
from app.mcp.guardrails import bind_mcp_caller, execute_pdp_guarded_tool, redact_ai_text
from app.models.h10_governance import HrAiInteractions
from app.schemas.ai_assistant import AiChatRequest, AiChatResponse
from app.services import employee as emp_service
from app.services import organisation as org_service
from app.services import payroll as payroll_service
from app.services import performance as perf_service
from app.services import time as time_service
from app.services.ai_intents import ResolvedAiIntent, resolve_ai_intent
from app.services.ai_proxy_client import HttpHrmsApiProxy
from app.services.outbox import enqueue_outbox_event

logger = get_logger(__name__)


async def _dispatch_ai_intent(
    db: AsyncSession,
    caller: CallerIdentity,
    resolved: ResolvedAiIntent,
    payload: AiChatRequest,
) -> dict[str, Any]:
    """Execute read-only service call under caller identity after PDP ALLOW."""
    key = resolved.intent_key
    if key == "MY_PAYSLIPS":
        slips = await payroll_service.list_my_payslips(db, caller)
        return {"payslip_count": len(slips)}

    if key == "BRANCH_PAYROLL" and resolved.resource.branch_id is not None:
        items = await payroll_service.list_branch_payroll_results(
            db, caller.company_id, resolved.resource.branch_id
        )
        return {"branch_result_count": len(items), "items": items}

    if key == "ATTENDANCE_EXCEPTIONS" and resolved.resource.branch_id is not None:
        rows = await time_service.list_open_attendance_exceptions(
            db, caller.company_id, resolved.resource.branch_id
        )
        return {
            "open_exception_count": len(rows),
            "exception_types": [r.exception_type for r in rows[:20]],
        }

    if key == "PERFORMANCE_SUMMARY":
        kpis = await perf_service.list_kpis(db, caller)
        pending_sops = await perf_service.list_pending_sops_for_employee(db, caller)
        return {"kpi_count": len(kpis), "pending_sop_count": len(pending_sops)}

    if payload.employee_id is not None and key == "ORG_DIRECTORY":
        profile = await emp_service.get_employee_profile(db, caller, payload.employee_id)
        full_name = f"{profile.first_name} {profile.last_name or ''}".strip()
        return {"employee_number": profile.employee_number, "display_name": full_name}

    branches = await org_service.list_branches(db, caller.company_id)
    return {"active_branch_count": len(branches)}


async def _synthesize_allowed_summary(
    connectors: ConnectorBundle | None,
    resolved: ResolvedAiIntent,
    prompt_redacted: str,
    structured_data: dict[str, Any],
) -> str:
    if connectors is None or connectors.ai_model is None:
        return f"Permitted response for intent '{resolved.intent_key}'."
    try:
        synth = await connectors.ai_model.synthesize_response(
            AiSynthesisRequest(
                intent_key=resolved.intent_key,
                prompt_redacted=prompt_redacted,
                structured_data=structured_data,
                sources=resolved.sources,
                correlation_id=get_correlation_id(),
            )
        )
        return redact_ai_text(synth.summary)
    except UpstreamUnavailableError as exc:
        logger.warning(
            "AI synthesis fallback engaged for intent=%s reason=%s",
            resolved.intent_key,
            exc.code,
        )
        return (
            f"Permitted response for intent '{resolved.intent_key}' "
            "(deterministic fallback during AI model unavailability)."
        )


def _build_ai_chat_response(
    resolved: ResolvedAiIntent, outcome: dict[str, Any], *, allowed_summary: str | None = None
) -> AiChatResponse:
    allowed = bool(outcome.get("allowed", False))
    summary = (
        redact_ai_text(str(outcome.get("message")))
        if not allowed
        else (allowed_summary or f"Permitted response for intent '{resolved.intent_key}'.")
    )
    return AiChatResponse(
        allowed=allowed,
        decision="ALLOW" if allowed else "DENY",
        reason_code=str(outcome.get("reason_code", "ALLOWED" if allowed else "MISSING_PERMISSION")),
        decision_id=outcome.get("decision_id"),
        resolved_action=resolved.actions[0],
        resolved_resources={
            "company_id": str(resolved.resource.company_id),
            "resource_type": resolved.resource.resource_type,
            "sensitivity_class": resolved.resource.sensitivity_class,
            "branch_id": str(resolved.resource.branch_id) if resolved.resource.branch_id else None,
        },
        summary=summary,
        sources=list(resolved.sources) if allowed else [],
        data=outcome.get("data", {}) if allowed else {},
        guidance=outcome.get("guidance"),
    )


def _enqueue_ai_outbox(
    session: AsyncSession, caller_user_id: UUID, resolved_action: str, outcome: dict[str, Any]
) -> None:
    decision_id_raw = outcome.get("decision_id")
    agg_id = UUID(decision_id_raw) if decision_id_raw else uuid4()
    enqueue_outbox_event(
        session,
        aggregate_type="AI_INTERACTION",
        aggregate_id=agg_id,
        event_type="AiInteractionLogged",
        payload={
            "decision_id": str(agg_id),
            "user_id": str(caller_user_id),
            "decision": outcome.get("decision", "DENY"),
            "reason_code": outcome.get("reason_code", "MISSING_PERMISSION"),
            "resolved_action": resolved_action,
        },
    )


async def handle_ai_chat(
    session: AsyncSession,
    caller: CallerIdentity,
    payload: AiChatRequest,
    *,
    connectors: ConnectorBundle | None = None,
) -> AiChatResponse:
    """Evaluate AI prompt strictly via central PDP (channel='AI'), redact & emit AiInteractionLogged."""
    resolved = resolve_ai_intent(
        payload.prompt, caller, branch_id=payload.branch_id, employee_id=payload.employee_id
    )

    async def _handler(db: AsyncSession, active_caller: CallerIdentity) -> dict[str, Any]:
        return await _dispatch_ai_intent(db, active_caller, resolved, payload)

    with bind_mcp_caller(caller, session_ref=payload.session_ref):
        outcome = await execute_pdp_guarded_tool(
            actions=resolved.actions,
            resource=resolved.resource,
            prompt_summary=payload.prompt,
            purpose=payload.purpose,
            handler=_handler,
            session=session,
            caller=caller,
            high_impact=resolved.high_impact,
            commit=False,
        )

    allowed_summary = (
        await _synthesize_allowed_summary(
            connectors, resolved, redact_ai_text(payload.prompt), outcome.get("data", {})
        )
        if outcome.get("allowed")
        else None
    )
    _enqueue_ai_outbox(session, caller.user_id, resolved.actions[0], outcome)
    await session.commit()
    return _build_ai_chat_response(resolved, outcome, allowed_summary=allowed_summary)


async def _evaluate_proxy_pdp_and_fetch(
    proxy: HttpHrmsApiProxy,
    resolved: ResolvedAiIntent,
    payload: AiChatRequest,
    forward_headers: dict[str, str],
) -> dict[str, Any]:
    pdp_out = await proxy.evaluate_ai_pdp(
        actions=resolved.actions,
        resource_type=resolved.resource.resource_type,
        sensitivity_class=resolved.resource.sensitivity_class,
        branch_id=resolved.resource.branch_id,
        owner_employee_id=resolved.resource.owner_employee_id,
        aggregation_level=resolved.resource.aggregation_level,
        domain=resolved.resource.domain,
        high_impact=resolved.high_impact,
        purpose=payload.purpose,
        forward_headers=forward_headers,
    )
    if not pdp_out.get("allowed"):
        return {**pdp_out, "data": {}}
    try:
        data = await proxy.fetch_intent_data(
            intent_key=resolved.intent_key,
            branch_id=resolved.resource.branch_id,
            payload=payload,
            forward_headers=forward_headers,
        )
    except AppError as exc:
        return {
            **pdp_out,
            "allowed": False,
            "decision": "DENY",
            "reason_code": exc.code,
            "message": redact_ai_text(exc.message),
            "data": {},
        }
    return {**pdp_out, "data": data}


async def handle_ai_chat_proxy(
    proxy: HttpHrmsApiProxy,
    base_caller: CallerIdentity,
    payload: AiChatRequest,
    *,
    forward_headers: dict[str, str],
    connectors: ConnectorBundle | None = None,
) -> AiChatResponse:
    """Execute zero-DB AI chat strictly via hrms-api HTTP proxy and AiModelPort."""
    caller = await proxy.hydrate_caller(base_caller, forward_headers)
    resolved = resolve_ai_intent(
        payload.prompt, caller, branch_id=payload.branch_id, employee_id=payload.employee_id
    )
    outcome = await _evaluate_proxy_pdp_and_fetch(proxy, resolved, payload, forward_headers)
    prompt_safe = redact_ai_text(payload.prompt)
    allowed_summary = (
        await _synthesize_allowed_summary(
            connectors, resolved, prompt_safe, outcome.get("data", {})
        )
        if outcome.get("allowed")
        else None
    )
    response = _build_ai_chat_response(resolved, outcome, allowed_summary=allowed_summary)
    await proxy.record_interaction(
        session_ref=payload.session_ref,
        prompt_summary=prompt_safe,
        resolved_action=response.resolved_action,
        resolved_resources=response.resolved_resources,
        decision=response.decision,
        reason_code=response.reason_code,
        decision_id=response.decision_id,
        response_summary=response.summary,
        forward_headers=forward_headers,
    )
    return response


async def list_ai_interactions(
    session: AsyncSession, caller: CallerIdentity, *, limit: int = 50, offset: int = 0
) -> list[HrAiInteractions]:
    """List redacted AI interaction logs strictly scoped to caller or caller's company auditor."""
    bounded_limit = min(max(limit, 1), 100)
    bounded_offset = max(offset, 0)
    stmt = select(HrAiInteractions).order_by(
        HrAiInteractions.created_at.desc(), HrAiInteractions.interaction_id.desc()
    )
    is_auditor = "CTO" in caller.roles or "OVERALL_ADMIN" in caller.roles
    if not is_auditor:
        stmt = stmt.where(HrAiInteractions.user_id == caller.user_id).offset(bounded_offset).limit(bounded_limit)
        return list((await session.execute(stmt)).scalars().all())

    company_str = str(caller.company_id)
    stmt = (
        stmt.where(HrAiInteractions.resolved_resources["company_id"].as_string() == company_str)
        .offset(bounded_offset)
        .limit(bounded_limit)
    )
    rows = (await session.execute(stmt)).scalars().all()
    return [
        r
        for r in rows
        if isinstance(r.resolved_resources, dict) and r.resolved_resources.get("company_id") == company_str
    ]
