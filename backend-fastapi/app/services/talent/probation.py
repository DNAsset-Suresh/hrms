"""Submodule B6.1d — Probation reminder windows, alerts & confirmation/extension decisions (Module H3)."""

from __future__ import annotations

from datetime import UTC, date, datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ValidationAppError
from app.models.h2_employees import HrEmployees
from app.models.h4_lifecycle import HrLifecycleEvents
from app.pdp.rls import apply_caller_rls_context
from app.schemas.talent import ProbationAlertOut, ProbationDecisionRequest
from app.services.employee.directory import load_employee_and_primary_assignment


def classify_probation_reminder_window(probation_end_date: date, *, today: date) -> str | None:
    """Classify T-30d, T-7d, or overdue escalation windows for probation tracking (HR-FR-017)."""
    delta_days = (probation_end_date - today).days
    if delta_days < 0:
        return "OVERDUE_ESCALATE"
    if delta_days <= 7:
        return "T_7"
    if delta_days <= 30:
        return "T_30"
    return None


async def list_probation_alerts(
    session: AsyncSession,
    company_id: UUID,
    *,
    today: date | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[ProbationAlertOut]:
    """List T-30d/T-7d/overdue probation alerts within company scope."""
    ref_date = today or date.today()
    emps = (
        await session.execute(
            select(HrEmployees)
            .where(
                HrEmployees.company_id == company_id,
                HrEmployees.employee_status == "ACTIVE",
                HrEmployees.confirmation_date.is_(None),
                HrEmployees.probation_end_date.is_not(None),
            )
            .order_by(HrEmployees.probation_end_date.asc())
            .limit(limit)
            .offset(offset)
        )
    ).scalars().all()

    alerts: list[ProbationAlertOut] = []
    for emp in emps:
        if emp.probation_end_date is None:
            continue
        stage = classify_probation_reminder_window(emp.probation_end_date, today=ref_date)
        if stage is not None:
            alerts.append(
                ProbationAlertOut(
                    employee_id=emp.employee_id,
                    employee_number=emp.employee_number,
                    probation_end_date=emp.probation_end_date,
                    window_stage=stage,  # type: ignore[arg-type]
                )
            )
    return alerts


def _apply_probation_decision(emp: HrEmployees, payload: ProbationDecisionRequest) -> None:
    if emp.employee_status != "ACTIVE":
        raise ConflictError("Probation decisions apply only to ACTIVE employees.")
    if payload.action == "CONFIRMATION":
        if emp.confirmation_date is not None:
            raise ConflictError("Employee probation is already confirmed.")
        emp.confirmation_date = payload.effective_date
    elif payload.action == "PROBATION_EXTENSION":
        if payload.new_probation_end_date is None or payload.new_probation_end_date < payload.effective_date:
            raise ValidationAppError("new_probation_end_date must be on or after effective_date.")
        emp.probation_end_date = payload.new_probation_end_date
    elif payload.action == "SEPARATION":
        emp.employee_status = "ON_NOTICE"


async def decide_probation(
    session: AsyncSession, caller: CallerIdentity, employee_id: UUID, payload: ProbationDecisionRequest
) -> HrLifecycleEvents:
    """Confirm, extend, or initiate separation for a probationary employee in caller's company."""
    await apply_caller_rls_context(session, caller)
    emp, _ = await load_employee_and_primary_assignment(
        session, employee_id, company_id=caller.company_id, for_update=True
    )
    from_vals = {
        "confirmation_date": emp.confirmation_date.isoformat() if emp.confirmation_date else None,
        "probation_end_date": emp.probation_end_date.isoformat() if emp.probation_end_date else None,
        "employee_status": emp.employee_status,
    }
    _apply_probation_decision(emp, payload)

    event = HrLifecycleEvents(
        employee_id=emp.employee_id,
        event_type=payload.action,
        effective_date=payload.effective_date,
        from_values=from_vals,
        to_values={
            "confirmation_date": emp.confirmation_date.isoformat() if emp.confirmation_date else None,
            "probation_end_date": emp.probation_end_date.isoformat() if emp.probation_end_date else None,
            "employee_status": emp.employee_status,
        },
        reason=payload.reason,
        event_status="APPLIED",
        applied_at=datetime.now(UTC),
        created_by_user_id=caller.user_id,
    )
    session.add(event)
    await session.commit()
    await session.refresh(event)
    return event
