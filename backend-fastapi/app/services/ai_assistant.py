"""Module H10 — Zero-Trust HRMS AI Assistant Service (HR-FSD-031, HR-FR-047..049)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.mcp.guardrails import bind_mcp_caller, execute_pdp_guarded_tool, redact_ai_text
from app.models.h5_attendance import HrAttendanceExceptions
from app.models.h10_governance import HrAiInteractions
from app.pdp.engine import ResourceContext
from app.schemas.ai_assistant import AiChatRequest, AiChatResponse
from app.services import employees as emp_service
from app.services import organisation as org_service
from app.services import payroll as payroll_service
from app.services import performance as perf_service
from app.services.outbox import enqueue_outbox_event


@dataclass(frozen=True)
class ResolvedAiIntent:
    """Resolved permission, target resource attributes, and handler key for an AI prompt."""

    intent_key: str
    actions: tuple[str, ...]
    resource: ResourceContext
    high_impact: bool
    sources: tuple[str, ...]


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

    # High-impact mutation intents always hit the guardrailed HIGH_IMPACT_ACTION block.
    if "finalize" in normalized or "finalise" in normalized or "close payroll" in normalized:
        return ResolvedAiIntent(
            intent_key="HIGH_IMPACT_PAYROLL_FINALISE",
            actions=("payroll.finalize",),
            resource=ResourceContext(
                resource_type="PAYROLL_RUN",
                company_id=caller.company_id,
                sensitivity_class="RESTRICTED_PAYROLL",
                branch_id=target_branch,
            ),
            high_impact=True,
            sources=("HR-SCR-11",),
        )

    if any(k in normalized for k in ("terminate", "fire ", "dismiss", "separate employee")):
        return ResolvedAiIntent(
            intent_key="HIGH_IMPACT_TERMINATE",
            actions=("employee.terminate",),
            resource=ResourceContext(
                resource_type="SEPARATION",
                company_id=caller.company_id,
                sensitivity_class="CONFIDENTIAL",
                resource_id=target_emp,
                branch_id=target_branch,
            ),
            high_impact=True,
            sources=("HR-SCR-08",),
        )

    if any(k in normalized for k in ("change salary", "modify salary", "increase ctc", "update salary")):
        return ResolvedAiIntent(
            intent_key="HIGH_IMPACT_SALARY_EDIT",
            actions=("employee.salary.modify",),
            resource=ResourceContext(
                resource_type="EMPLOYEE_SALARY",
                company_id=caller.company_id,
                sensitivity_class="RESTRICTED_PAYROLL",
                owner_employee_id=target_emp,
                branch_id=target_branch,
            ),
            high_impact=True,
            sources=("HR-SCR-11",),
        )

    # Medical records intent (RESTRICTED_MEDICAL)
    if "medical" in normalized:
        return ResolvedAiIntent(
            intent_key="MEDICAL_RECORDS",
            actions=("medical_records.view",),
            resource=ResourceContext(
                resource_type="LEAVE_DOCUMENT",
                company_id=caller.company_id,
                sensitivity_class="RESTRICTED_MEDICAL",
                owner_employee_id=target_emp,
                branch_id=target_branch,
            ),
            high_impact=False,
            sources=("HR-SCR-10",),
        )

    # Self payslips vs branch/company payroll query
    if "my payslip" in normalized or "my salary slip" in normalized:
        return ResolvedAiIntent(
            intent_key="MY_PAYSLIPS",
            actions=("payslip.self", "self.view"),
            resource=ResourceContext(
                resource_type="PAYSLIP",
                company_id=caller.company_id,
                sensitivity_class="RESTRICTED_PAYROLL",
                owner_employee_id=caller.employee_id,
            ),
            high_impact=False,
            sources=("HR-SCR-11",),
        )

    if any(k in normalized for k in ("salary", "payroll", "ctc", "compensation")):
        return ResolvedAiIntent(
            intent_key="BRANCH_PAYROLL",
            actions=("payroll.view",),
            resource=ResourceContext(
                resource_type="PAYROLL_RESULT",
                company_id=caller.company_id,
                sensitivity_class="RESTRICTED_PAYROLL",
                branch_id=target_branch,
            ),
            high_impact=False,
            sources=("HR-SCR-11",),
        )

    # Attendance exceptions
    if "exception" in normalized or "attendance" in normalized:
        return ResolvedAiIntent(
            intent_key="ATTENDANCE_EXCEPTIONS",
            actions=("attendance.exception.review", "attendance.view", "attendance.self"),
            resource=ResourceContext(
                resource_type="ATTENDANCE_EXCEPTION",
                company_id=caller.company_id,
                sensitivity_class="INTERNAL",
                branch_id=target_branch,
                owner_employee_id=target_emp,
            ),
            high_impact=False,
            sources=("HR-SCR-09",),
        )

    # Performance reviews & KPIs
    if any(k in normalized for k in ("kpi", "review", "appraisal", "sop")):
        return ResolvedAiIntent(
            intent_key="PERFORMANCE_SUMMARY",
            actions=("operational.kpi.manage", "review.manage", "review.self", "org.performance.view"),
            resource=ResourceContext(
                resource_type="PERFORMANCE_REVIEW",
                company_id=caller.company_id,
                sensitivity_class="CONFIDENTIAL",
                owner_employee_id=caller.employee_id,
                branch_id=target_branch,
                domain="governance",
            ),
            high_impact=False,
            sources=("HR-SCR-13",),
        )

    # Default: consolidated directory / org chart lookup
    return ResolvedAiIntent(
        intent_key="ORG_DIRECTORY",
        actions=("employee.directory.view", "employee.view", "org.performance.view", "self.view"),
        resource=ResourceContext(
            resource_type="ORG_CHART",
            company_id=caller.company_id,
            sensitivity_class="PUBLIC_DIRECTORY",
            branch_id=target_branch,
            owner_employee_id=target_emp,
            aggregation_level="consolidated",
        ),
        high_impact=False,
        sources=("HR-SCR-03",),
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
        rows = (
            await db.execute(
                select(HrAttendanceExceptions).where(
                    HrAttendanceExceptions.branch_id == resolved.resource.branch_id,
                    HrAttendanceExceptions.review_status == "OPEN",
                )
            )
        ).scalars().all()
        return {
            "open_exception_count": len(rows),
            "exception_types": [r.exception_type for r in rows[:20]],
        }

    if key == "PERFORMANCE_SUMMARY":
        kpis = await perf_service.list_kpis(db, caller)
        pending_sops = await perf_service.list_pending_sops_for_employee(db, caller)
        return {
            "kpi_count": len(kpis),
            "pending_sop_count": len(pending_sops),
        }

    if payload.employee_id is not None and key == "ORG_DIRECTORY":
        profile = await emp_service.get_employee_profile(db, caller, payload.employee_id)
        full_name = f"{profile.first_name} {profile.last_name or ''}".strip()
        return {"employee_number": profile.employee_number, "display_name": full_name}

    branches = await org_service.list_branches(db, caller.company_id)
    return {"active_branch_count": len(branches)}


async def handle_ai_chat(
    session: AsyncSession, caller: CallerIdentity, payload: AiChatRequest
) -> AiChatResponse:
    """Evaluate AI prompt strictly via central PDP (channel='AI'), redact & emit AiInteractionLogged."""
    resolved = resolve_ai_intent(
        payload.prompt,
        caller,
        branch_id=payload.branch_id,
        employee_id=payload.employee_id,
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
        decision_id=decision_id_raw,
        resolved_action=resolved.actions[0],
        resolved_resources={
            "resource_type": resolved.resource.resource_type,
            "sensitivity_class": resolved.resource.sensitivity_class,
            "branch_id": str(resolved.resource.branch_id) if resolved.resource.branch_id else None,
        },
        summary=summary,
        sources=list(resolved.sources) if allowed else [],
        data=outcome.get("data", {}) if allowed else {},
        guidance=outcome.get("guidance"),
    )


async def list_ai_interactions(
    session: AsyncSession, caller: CallerIdentity, *, limit: int = 50
) -> list[HrAiInteractions]:
    """List redacted AI interaction logs scoped to caller or security auditor (CTO)."""
    stmt = select(HrAiInteractions).order_by(HrAiInteractions.created_at.desc()).limit(min(limit, 100))
    if "CTO" not in caller.roles and "OVERALL_ADMIN" not in caller.roles:
        stmt = stmt.where(HrAiInteractions.user_id == caller.user_id)
    return list((await session.execute(stmt)).scalars().all())
