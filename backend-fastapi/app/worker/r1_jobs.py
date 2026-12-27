"""Scheduled R1 background worker jobs & dispatcher (H3 alerts, H10/H11 housekeeping, Time)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import NotificationMessage
from app.connectors.registry import ConnectorBundle, get_connectors
from app.db.session import apply_rls_context
from app.models.h2_employees import HrEmployees
from app.models.h3_talent import HrChecklistItems, HrChecklists
from app.models.h4_lifecycle import HrAccessProvisioningRequests
from app.models.h10_governance import HrAccessRecertifications
from app.services.notifications import create_user_notification
from app.services.outbox import enqueue_outbox_event
from app.services.reporting.refresh_exports import expire_stale_export_jobs
from app.services.talent.probation import classify_probation_reminder_window
from app.worker.r1_attendance_jobs import (
    LATE_HALF_DAY_MINUTES,
    AttendanceDetectionSummary,
    LeaveAccrualSummary,
    _detect_record_anomalies,
    detect_attendance_exceptions,
    run_leave_accruals,
)

__all__ = [
    "LATE_HALF_DAY_MINUTES",
    "AlertsSummary",
    "AttendanceDetectionSummary",
    "HousekeepingSummary",
    "LeaveAccrualSummary",
    "R1JobName",
    "_detect_record_anomalies",
    "detect_attendance_exceptions",
    "run_governance_and_export_housekeeping",
    "run_leave_accruals",
    "run_probation_and_onboarding_alerts",
    "run_scheduled_r1_job",
]

R1JobName = Literal["attendance-exceptions", "leave-accruals", "alerts", "housekeeping", "all"]


@dataclass(frozen=True)
class AlertsSummary:
    """Summary returned by the probation & onboarding checklist reminder job."""

    as_of_date: date
    probation_alerts_sent: int
    onboarding_reminders_sent: int


@dataclass(frozen=True)
class HousekeepingSummary:
    """Summary returned by governance recertification & export housekeeping."""

    expired_exports: int
    overdue_recertifications_revoked: int


async def _send_probation_alerts(session: AsyncSession, bundle: ConnectorBundle, ref_date: date) -> int:
    emps = (
        await session.execute(
            select(HrEmployees).where(
                HrEmployees.employee_status == "ACTIVE",
                HrEmployees.confirmation_date.is_(None),
                HrEmployees.probation_end_date.is_not(None),
                HrEmployees.user_id.is_not(None),
            )
        )
    ).scalars().all()
    sent = 0
    for emp in emps:
        if emp.probation_end_date is None or emp.user_id is None:
            continue
        stage = classify_probation_reminder_window(emp.probation_end_date, today=ref_date)
        if stage is None:
            continue
        await bundle.sales_notify.send_notification(
            NotificationMessage(
                recipient_user_id=emp.user_id,
                template_code=f"HR_PROBATION_{stage}",
                reference_type="EMPLOYEE",
                reference_id=str(emp.employee_id),
                metadata={"window_stage": stage, "probation_end_date": emp.probation_end_date.isoformat()},
                correlation_id=f"probation:{emp.employee_id}:{ref_date.isoformat()}",
            )
        )
        await create_user_notification(
            session,
            company_id=emp.company_id,
            recipient_user_id=emp.user_id,
            notif_type="task_reminder",
            title=f"Probation review ({stage})",
            message=f"Probation review due for end date {emp.probation_end_date.isoformat()}.",
            related_entity="EMPLOYEE",
            related_id=str(emp.employee_id),
            action_url="/recruitment",
            deduplicate_unread=True,
        )
        sent += 1
    return sent


async def _send_onboarding_reminders(session: AsyncSession, bundle: ConnectorBundle, ref_date: date) -> int:
    rows = (
        await session.execute(
            select(HrChecklistItems, HrEmployees.company_id)
            .join(HrChecklists, HrChecklists.checklist_id == HrChecklistItems.checklist_id)
            .join(HrEmployees, HrEmployees.employee_id == HrChecklists.employee_id)
            .where(
                HrChecklists.checklist_status == "OPEN",
                HrChecklistItems.item_status == "OPEN",
                HrChecklistItems.due_date.is_not(None),
                HrChecklistItems.due_date < ref_date,
                HrChecklistItems.owner_user_id.is_not(None),
            )
        )
    ).all()
    sent = 0
    for item, company_id in rows:
        if item.owner_user_id is None:
            continue
        await bundle.sales_notify.send_notification(
            NotificationMessage(
                recipient_user_id=item.owner_user_id,
                template_code="HR_CHECKLIST_OVERDUE",
                reference_type="CHECKLIST_ITEM",
                reference_id=str(item.item_id),
                metadata={"item_code": item.item_code, "due_date": item.due_date.isoformat() if item.due_date else ""},
                correlation_id=f"checklist:{item.item_id}:{ref_date.isoformat()}",
            )
        )
        due_str = item.due_date.isoformat() if item.due_date else "today"
        await create_user_notification(
            session,
            company_id=company_id,
            recipient_user_id=item.owner_user_id,
            notif_type="onboarding_task",
            title="Overdue onboarding item",
            message=f"Checklist item {item.item_code} was due {due_str}.",
            related_entity="CHECKLIST_ITEM",
            related_id=str(item.item_id),
            action_url="/onboarding",
            deduplicate_unread=True,
        )
        sent += 1
    return sent


async def run_probation_and_onboarding_alerts(
    session: AsyncSession, *, as_of_date: date | None = None, connectors: ConnectorBundle | None = None
) -> AlertsSummary:
    """Emit reference-only notifications for probation reminder windows and overdue onboarding tasks."""
    await apply_rls_context(session, bypass_rls=True)
    ref_date = as_of_date or datetime.now(UTC).date()
    bundle = connectors or get_connectors()
    probation_sent = await _send_probation_alerts(session, bundle, ref_date)
    onboarding_sent = await _send_onboarding_reminders(session, bundle, ref_date)
    await session.commit()
    return AlertsSummary(
        as_of_date=ref_date,
        probation_alerts_sent=probation_sent,
        onboarding_reminders_sent=onboarding_sent,
    )


async def run_governance_and_export_housekeeping(
    session: AsyncSession, *, as_of: datetime | None = None, overdue_days: int = 30
) -> HousekeepingSummary:
    """Expire stale export jobs and auto-revoke overdue PENDING access recertifications."""
    await apply_rls_context(session, bypass_rls=True)
    now = as_of or datetime.now(UTC)
    expired = await expire_stale_export_jobs(session, as_of=now)

    cutoff = now - timedelta(days=overdue_days)
    overdue_recs = (
        await session.execute(
            select(HrAccessRecertifications)
            .where(HrAccessRecertifications.decision == "PENDING", HrAccessRecertifications.created_at <= cutoff)
            .with_for_update()
        )
    ).scalars().all()
    for rec in overdue_recs:
        rec.decision = "REVOKE"
        rec.decided_at = now
        prov = HrAccessProvisioningRequests(
            employee_id=rec.subject_employee_id,
            request_type="MOVER",
            roles_to_remove=[{"shared_role_id": str(rec.shared_role_id), "reason": "RECERTIFICATION_OVERDUE"}],
            request_status="QUEUED",
            requested_at=now,
        )
        session.add(prov)
        await session.flush()
        rec.provisioning_request_id = prov.provisioning_request_id
        enqueue_outbox_event(
            session,
            aggregate_type="ACCESS_RECERTIFICATION",
            aggregate_id=rec.recertification_id,
            event_type="RoleRevoked",
            payload={
                "recertification_id": rec.recertification_id,
                "subject_employee_id": rec.subject_employee_id,
                "shared_role_id": rec.shared_role_id,
                "provisioning_request_id": prov.provisioning_request_id,
            },
        )
    await session.commit()
    return HousekeepingSummary(expired_exports=expired, overdue_recertifications_revoked=len(overdue_recs))


async def run_scheduled_r1_job(
    session: AsyncSession, job_name: R1JobName, *, target_date: date | None = None
) -> dict[str, object]:
    """Dispatch a scheduled R1 job (or all jobs sequentially) inside one worker session."""
    results: dict[str, object] = {}
    if job_name in ("attendance-exceptions", "all"):
        results["attendance_exceptions"] = await detect_attendance_exceptions(session, target_date=target_date)
    if job_name in ("leave-accruals", "all"):
        results["leave_accruals"] = await run_leave_accruals(session, effective_date=target_date)
    if job_name in ("alerts", "all"):
        results["alerts"] = await run_probation_and_onboarding_alerts(session, as_of_date=target_date)
    if job_name in ("housekeeping", "all"):
        as_of_dt = datetime.combine(target_date, datetime.min.time(), tzinfo=UTC) if target_date else None
        results["housekeeping"] = await run_governance_and_export_housekeeping(session, as_of=as_of_dt)
    return results
