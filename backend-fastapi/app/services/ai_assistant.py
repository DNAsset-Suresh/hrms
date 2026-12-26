"""Module H10 — Zero-Trust HRMS AI Assistant Service (HR-FSD-031, HR-FR-047..049)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.mcp.guardrails import bind_mcp_caller, execute_pdp_guarded_tool, redact_ai_text
from app.models.h10_governance import HrAiInteractions
from app.pdp.catalogue import SensitivityClass
from app.pdp.engine import ResourceContext
from app.schemas.ai_assistant import AiChatRequest, AiChatResponse
from app.services import employee as emp_service
from app.services import organisation as org_service
from app.services import payroll as payroll_service
from app.services import performance as perf_service
from app.services import time as time_service
from app.services.outbox import enqueue_outbox_event

ScopeMode = Literal["branch", "id_and_branch", "emp_owner_branch", "self_emp", "emp_and_branch"]


@dataclass(frozen=True)
class ResolvedAiIntent:
    """Resolved permission, target resource attributes, and handler key for an AI prompt."""

    intent_key: str
    actions: tuple[str, ...]
    resource: ResourceContext
    high_impact: bool
    sources: tuple[str, ...]


@dataclass(frozen=True)
class _IntentRule:
    keywords: tuple[str, ...]
    intent_key: str
    actions: tuple[str, ...]
    resource_type: str
    sensitivity_class: SensitivityClass
    scope_mode: ScopeMode
    high_impact: bool = False
    sources: tuple[str, ...] = ()
    aggregation_level: Literal["individual", "consolidated"] = "individual"
    domain: str = "hr"


_AI_INTENT_RULES: tuple[_IntentRule, ...] = (
    _IntentRule(
        keywords=("finalize", "finalise", "close payroll"),
        intent_key="HIGH_IMPACT_PAYROLL_FINALISE",
        actions=("payroll.finalize",),
        resource_type="PAYROLL_RUN",
        sensitivity_class="RESTRICTED_PAYROLL",
        scope_mode="branch",
        high_impact=True,
        sources=("HR-SCR-11",),
    ),
    _IntentRule(
        keywords=("terminate", "fire ", "dismiss", "separate employee"),
        intent_key="HIGH_IMPACT_TERMINATE",
        actions=("employee.terminate",),
        resource_type="SEPARATION",
        sensitivity_class="CONFIDENTIAL",
        scope_mode="id_and_branch",
        high_impact=True,
        sources=("HR-SCR-08",),
    ),
    _IntentRule(
        keywords=("change salary", "modify salary", "increase ctc", "update salary"),
        intent_key="HIGH_IMPACT_SALARY_EDIT",
        actions=("employee.salary.modify",),
        resource_type="EMPLOYEE_SALARY",
        sensitivity_class="RESTRICTED_PAYROLL",
        scope_mode="emp_owner_branch",
        high_impact=True,
        sources=("HR-SCR-11",),
    ),
    _IntentRule(
        keywords=("medical",),
        intent_key="MEDICAL_RECORDS",
        actions=("medical_records.view",),
        resource_type="LEAVE_DOCUMENT",
        sensitivity_class="RESTRICTED_MEDICAL",
        scope_mode="emp_owner_branch",
        sources=("HR-SCR-10",),
    ),
    _IntentRule(
        keywords=("my payslip", "my salary slip"),
        intent_key="MY_PAYSLIPS",
        actions=("payslip.self", "self.view"),
        resource_type="PAYSLIP",
        sensitivity_class="RESTRICTED_PAYROLL",
        scope_mode="self_emp",
        sources=("HR-SCR-11",),
    ),
    _IntentRule(
        keywords=("salary", "payroll", "ctc", "compensation"),
        intent_key="BRANCH_PAYROLL",
        actions=("payroll.view",),
        resource_type="PAYROLL_RESULT",
        sensitivity_class="RESTRICTED_PAYROLL",
        scope_mode="branch",
        sources=("HR-SCR-11",),
    ),
    _IntentRule(
        keywords=("exception", "attendance"),
        intent_key="ATTENDANCE_EXCEPTIONS",
        actions=("attendance.exception.review", "attendance.view", "attendance.self"),
        resource_type="ATTENDANCE_EXCEPTION",
        sensitivity_class="INTERNAL",
        scope_mode="emp_owner_branch",
        sources=("HR-SCR-09",),
    ),
    _IntentRule(
        keywords=("kpi", "review", "appraisal", "sop"),
        intent_key="PERFORMANCE_SUMMARY",
        actions=("operational.kpi.manage", "review.manage", "review.self", "org.performance.view"),
        resource_type="PERFORMANCE_REVIEW",
        sensitivity_class="CONFIDENTIAL",
        scope_mode="emp_and_branch",
        sources=("HR-SCR-13",),
        domain="governance",
    ),
)

_DEFAULT_DIRECTORY_RULE = _IntentRule(
    keywords=(),
    intent_key="ORG_DIRECTORY",
    actions=("employee.directory.view", "employee.view", "org.performance.view", "self.view"),
    resource_type="ORG_CHART",
    sensitivity_class="PUBLIC_DIRECTORY",
    scope_mode="emp_owner_branch",
    sources=("HR-SCR-03",),
    aggregation_level="consolidated",
)


def _build_intent_from_rule(
    rule: _IntentRule,
    caller: CallerIdentity,
    *,
    target_branch: UUID | None,
    target_emp: UUID | None,
) -> ResolvedAiIntent:
    resource_id = target_emp if rule.scope_mode == "id_and_branch" else None
    owner_employee_id: UUID | None = None
    if rule.scope_mode in {"emp_owner_branch"}:
        owner_employee_id = target_emp
    elif rule.scope_mode in {"self_emp", "emp_and_branch"}:
        owner_employee_id = caller.employee_id

    branch_id = None if rule.scope_mode == "self_emp" else target_branch
    resource = ResourceContext(
        resource_type=rule.resource_type,
        company_id=caller.company_id,
        sensitivity_class=rule.sensitivity_class,
        resource_id=resource_id,
        branch_id=branch_id,
        owner_employee_id=owner_employee_id,
        aggregation_level=rule.aggregation_level,
        domain=rule.domain,
    )
    return ResolvedAiIntent(
        intent_key=rule.intent_key,
        actions=rule.actions,
        resource=resource,
        high_impact=rule.high_impact,
        sources=rule.sources,
    )


def resolve_ai_intent(
    prompt: str,
    caller: CallerIdentity,
    *,
    branch_id: UUID | None = None,
    employee_id: UUID | None = None,
) -> ResolvedAiIntent:
    """Deterministically resolve user prompt intent to an action + ResourceContext."""
    normalized = prompt.lower().strip()
    target_branch = branch_id or (
        caller.assigned_branch_ids[0] if caller.assigned_branch_ids else None
    )
    target_emp = employee_id or caller.employee_id

    matched_rule = next(
        (rule for rule in _AI_INTENT_RULES if any(kw in normalized for kw in rule.keywords)),
        _DEFAULT_DIRECTORY_RULE,
    )
    return _build_intent_from_rule(
        matched_rule,
        caller,
        target_branch=target_branch,
        target_emp=target_emp,
    )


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


def _build_ai_chat_response(resolved: ResolvedAiIntent, outcome: dict[str, Any]) -> AiChatResponse:
    allowed = bool(outcome.get("allowed", False))
    summary = (
        redact_ai_text(str(outcome.get("message")))
        if not allowed
        else f"Permitted response for intent '{resolved.intent_key}'."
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


async def handle_ai_chat(
    session: AsyncSession, caller: CallerIdentity, payload: AiChatRequest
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

    decision_id_raw = outcome.get("decision_id")
    agg_id = UUID(decision_id_raw) if decision_id_raw else uuid4()
    enqueue_outbox_event(
        session,
        aggregate_type="AI_INTERACTION",
        aggregate_id=agg_id,
        event_type="AiInteractionLogged",
        payload={
            "decision_id": str(agg_id),
            "user_id": str(caller.user_id),
            "decision": outcome.get("decision", "DENY"),
            "reason_code": outcome.get("reason_code", "MISSING_PERMISSION"),
            "resolved_action": resolved.actions[0],
        },
    )
    await session.commit()
    return _build_ai_chat_response(resolved, outcome)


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
