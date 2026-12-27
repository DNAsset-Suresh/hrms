"""Flow #25 Inbound Event Consumer — idempotent processing into hr_inbox_events and HRMS state."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ValidationAppError
from app.core.logging import get_logger
from app.db.session import apply_rls_context, company_wide_rls
from app.models.h1_org import HrBranches, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h4_lifecycle import HrAccessProvisioningRequests, HrLifecycleEvents
from app.models.h12_district import HrAccessGrants
from app.models.outbox import HrInboxEvent
from app.services.notifications import create_user_notification
from app.services.organisation.seats import sync_seats
from app.services.organisation.shared_offices import enqueue_branch_event
from app.services.outbox import enqueue_outbox_event

InboundStatus = Literal["PROCESSED", "DUPLICATE", "IGNORED"]
logger = get_logger(__name__)


@dataclass(frozen=True)
class InboundProcessResult:
    """Result summary for an inbound Flow #25 event."""

    message_id: str
    event_type: str
    status: InboundStatus
    detail: str = ""


def _parse_optional_uuid(raw: Any) -> UUID | None:
    if isinstance(raw, UUID):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            return UUID(raw.strip())
        except ValueError:
            return None
    return None


async def _revoke_grants_and_emit(session: AsyncSession, emp: HrEmployees, now: datetime) -> int:
    active_grants = (
        await session.execute(
            select(HrAccessGrants)
            .where(HrAccessGrants.employee_id == emp.employee_id, HrAccessGrants.revoked_at.is_(None))
            .with_for_update()
        )
    ).scalars().all()
    for grant in active_grants:
        grant.revoked_at = now
    sep_date = emp.separation_date or now.date()
    enqueue_outbox_event(
        session,
        aggregate_type="EMPLOYEE",
        aggregate_id=emp.employee_id,
        event_type="EmployeeSeparated",
        payload={
            "employee_id": emp.employee_id,
            "user_id": emp.user_id,
            "separation_date": sep_date.isoformat(),
            "revoked_grants": len(active_grants),
            "trigger": "UserDisabled",
        },
    )
    return len(active_grants)


async def _release_seats(session: AsyncSession, emp: HrEmployees) -> None:
    """End the leaver's assignments so their positions can be filled again (HR-FR-004)."""
    assert emp.separation_date is not None
    async with company_wide_rls(session, emp.company_id):
        stmt = select(HrEmployeeAssignments).where(
            HrEmployeeAssignments.employee_id == emp.employee_id,
            HrEmployeeAssignments.valid_until.is_(None),
        )
        held = (await session.execute(stmt)).scalars().all()
        for assignment in held:
            assignment.valid_until = max(emp.separation_date, assignment.valid_from)
        await sync_seats(session, [a.position_id for a in held])


async def _handle_user_disabled(session: AsyncSession, payload: dict[str, Any], now: datetime) -> tuple[InboundStatus, str]:
    target_user_id = _parse_optional_uuid(payload.get("user_id"))
    target_emp_id = _parse_optional_uuid(payload.get("employee_id"))
    stmt = select(HrEmployees)
    if target_emp_id is not None:
        stmt = stmt.where(HrEmployees.employee_id == target_emp_id)
    elif target_user_id is not None:
        stmt = stmt.where(HrEmployees.user_id == target_user_id)
    else:
        logger.warning("Ignoring malformed UserDisabled payload without valid user_id or employee_id.")
        return "IGNORED", "No valid user_id or employee_id in payload"

    emp = (await session.execute(stmt.with_for_update())).scalar_one_or_none()
    if emp is None:
        logger.warning("Ignoring UserDisabled event: matching employee record not found.")
        return "IGNORED", "Employee record not found"
    if emp.employee_status != "SEPARATED":
        emp.employee_status = "SEPARATED"
    if emp.separation_date is None:
        emp.separation_date = now.date()
    await _release_seats(session, emp)

    session.add(
        HrLifecycleEvents(
            employee_id=emp.employee_id,
            event_type="SEPARATION",
            effective_date=emp.separation_date,
            from_values={"source_event": "UserDisabled"},
            to_values={"employee_status": "SEPARATED"},
            reason=str(payload.get("reason") or "Shared identity UserDisabled event"),
            event_status="APPLIED",
            applied_at=now,
        )
    )
    revoked = await _revoke_grants_and_emit(session, emp, now)
    return "PROCESSED", f"Separated employee {emp.employee_id}; revoked {revoked} grant(s)"


async def _handle_access_request_decided(session: AsyncSession, payload: dict[str, Any], now: datetime) -> tuple[InboundStatus, str]:
    prov_id = _parse_optional_uuid(payload.get("provisioning_request_id"))
    shared_id = _parse_optional_uuid(payload.get("shared_access_request_id"))
    decision = str(payload.get("decision") or payload.get("request_status") or "").upper()
    if decision not in ("APPROVED", "REJECTED", "APPLIED", "FAILED"):
        logger.warning("Ignoring AccessRequestDecided with unsupported decision '%s'.", decision)
        return "IGNORED", f"Ignored unsupported decision '{decision}'"

    stmt = select(HrAccessProvisioningRequests)
    if prov_id is not None:
        stmt = stmt.where(HrAccessProvisioningRequests.provisioning_request_id == prov_id)
    elif shared_id is not None:
        stmt = stmt.where(HrAccessProvisioningRequests.shared_access_request_id == shared_id)
    else:
        logger.warning("Ignoring AccessRequestDecided missing provisioning/shared request identifier.")
        return "IGNORED", "Missing provisioning_request_id or shared_access_request_id"

    req = (await session.execute(stmt.with_for_update())).scalar_one_or_none()
    if req is None:
        logger.warning("Ignoring AccessRequestDecided: provisioning request not found.")
        return "IGNORED", "Provisioning request not found"
    req.request_status = decision
    req.completed_at = now
    return "PROCESSED", f"Updated provisioning request {req.provisioning_request_id} -> {decision}"


async def _notify_office_deactivation(session: AsyncSession, branch: HrBranches) -> int:
    admin_users = (
        await session.execute(
            select(HrEmployees.user_id)
            .join(
                HrEmployeeAssignments,
                (HrEmployeeAssignments.employee_id == HrEmployees.employee_id)
                & (HrEmployeeAssignments.valid_until.is_(None)),
            )
            .join(HrDesignations, HrDesignations.designation_id == HrEmployeeAssignments.designation_id)
            .where(
                HrEmployees.company_id == branch.company_id,
                HrEmployees.employee_status != "SEPARATED",
                HrEmployees.user_id.is_not(None),
                HrDesignations.designation_code.in_(("OVERALL_ADMIN", "HR_ADMIN")),
            )
        )
    ).scalars().all()
    sent = 0
    for uid in dict.fromkeys(u for u in admin_users if u is not None):
        created = await create_user_notification(
            session,
            company_id=branch.company_id,
            recipient_user_id=uid,
            notif_type="org_alert",
            title=f"Shared office deactivated for {branch.branch_code}",
            message=f"Branch {branch.branch_name} ({branch.branch_code}) moved to PLANNED because shared office {branch.office_id} was deactivated.",
            related_entity="BRANCH",
            related_id=str(branch.branch_id),
            action_url="/settings",
            deduplicate_unread=True,
        )
        if created is not None:
            sent += 1
    return sent


async def _handle_office_deactivated(session: AsyncSession, payload: dict[str, Any]) -> tuple[InboundStatus, str]:
    office_id = _parse_optional_uuid(payload.get("office_id"))
    if office_id is None:
        return "IGNORED", "Missing valid office_id in OfficeDeactivated payload"
    branch = (
        await session.execute(select(HrBranches).where(HrBranches.office_id == office_id).with_for_update())
    ).scalar_one_or_none()
    if branch is None:
        return "IGNORED", "No HRMS branch mapped to deactivated office"
    if branch.branch_status == "CLOSED":
        return "IGNORED", f"Branch {branch.branch_id} is already CLOSED"

    branch.branch_status = "PLANNED"
    await session.flush()
    enqueue_branch_event(session, branch, event_type="BranchChanged")
    await apply_rls_context(session, company_id=branch.company_id, branch_ids=["*"], bypass_rls=False)
    notified = await _notify_office_deactivation(session, branch)
    return "PROCESSED", f"Branch {branch.branch_id} moved to PLANNED; notified {notified} admin(s)"


async def _handle_office_updated(session: AsyncSession, payload: dict[str, Any]) -> tuple[InboundStatus, str]:
    status_val = str(payload.get("office_status") or payload.get("status") or "").upper()
    if status_val == "INACTIVE":
        return await _handle_office_deactivated(session, payload)
    office_id = _parse_optional_uuid(payload.get("office_id"))
    if office_id is None:
        return "IGNORED", "Missing valid office_id in OfficeUpdated payload"
    branch = (
        await session.execute(select(HrBranches).where(HrBranches.office_id == office_id).with_for_update())
    ).scalar_one_or_none()
    if branch is None:
        return "IGNORED", "No HRMS branch mapped to updated office"
    enqueue_branch_event(session, branch, event_type="BranchChanged")
    return "PROCESSED", f"Synchronized BranchChanged for branch {branch.branch_id}"


async def _dispatch_inbound_event(
    session: AsyncSession, event_type: str, message_id: str, payload: dict[str, Any], now: datetime
) -> tuple[InboundStatus, str]:
    if event_type == "UserDisabled":
        return await _handle_user_disabled(session, payload, now)
    if event_type == "AccessRequestDecided":
        return await _handle_access_request_decided(session, payload, now)
    if event_type == "OfficeDeactivated":
        return await _handle_office_deactivated(session, payload)
    if event_type == "OfficeUpdated":
        return await _handle_office_updated(session, payload)
    if event_type in ("ConsentGranted", "ConsentWithdrawn", "ExpenseApproved"):
        return "PROCESSED", f"Recorded {event_type} event in hr_inbox_events"
    logger.warning("Stored unrecognized inbound event_type '%s' (message_id=%s).", event_type, message_id)
    return "IGNORED", f"Stored unrecognized event {event_type}"


async def process_inbound_event(
    session: AsyncSession,
    *,
    message_id: str,
    event_type: str,
    source_system: str,
    correlation_id: str,
    payload: dict[str, Any],
) -> InboundProcessResult:
    """Process one Flow #25 inbound event idempotently via hr_inbox_events deduplication."""
    if not message_id.strip() or not event_type.strip():
        raise ValidationAppError("Inbound message_id and event_type are required.")
    await apply_rls_context(session, bypass_rls=True)
    existing = (
        await session.execute(select(HrInboxEvent).where(HrInboxEvent.message_id == message_id))
    ).scalar_one_or_none()
    if existing is not None:
        return InboundProcessResult(message_id=message_id, event_type=event_type, status="DUPLICATE", detail="Already processed")

    now = datetime.now(UTC)
    try:
        async with session.begin_nested():
            session.add(
                HrInboxEvent(
                    message_id=message_id,
                    source_system=source_system,
                    event_type=event_type,
                    correlation_id=correlation_id,
                    payload=payload,
                )
            )
            await session.flush()
    except IntegrityError:
        return InboundProcessResult(
            message_id=message_id,
            event_type=event_type,
            status="DUPLICATE",
            detail="Already processed concurrently",
        )
    status_val, detail = await _dispatch_inbound_event(session, event_type, message_id, payload, now)
    await session.commit()
    return InboundProcessResult(message_id=message_id, event_type=event_type, status=status_val, detail=detail)
