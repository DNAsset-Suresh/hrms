"""Flow #25 Inbound Event Consumer — idempotent processing into hr_inbox_events and HRMS state."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ValidationAppError
from app.core.logging import get_logger
from app.db.session import apply_rls_context
from app.models.h2_employees import HrEmployees
from app.models.h4_lifecycle import HrAccessProvisioningRequests, HrLifecycleEvents
from app.models.h12_district import HrAccessGrants
from app.models.outbox import HrInboxEvent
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
    assert emp.separation_date is not None
    enqueue_outbox_event(
        session,
        aggregate_type="EMPLOYEE",
        aggregate_id=emp.employee_id,
        event_type="EmployeeSeparated",
        payload={
            "employee_id": emp.employee_id,
            "user_id": emp.user_id,
            "separation_date": emp.separation_date.isoformat(),
            "revoked_grants": len(active_grants),
            "trigger": "UserDisabled",
        },
    )
    return len(active_grants)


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


async def _dispatch_inbound_event(
    session: AsyncSession, event_type: str, message_id: str, payload: dict[str, Any], now: datetime
) -> tuple[InboundStatus, str]:
    if event_type == "UserDisabled":
        return await _handle_user_disabled(session, payload, now)
    if event_type == "AccessRequestDecided":
        return await _handle_access_request_decided(session, payload, now)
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
    session.add(
        HrInboxEvent(
            message_id=message_id,
            source_system=source_system,
            event_type=event_type,
            correlation_id=correlation_id,
            payload=payload,
        )
    )
    status_val, detail = await _dispatch_inbound_event(session, event_type, message_id, payload, now)
    await session.commit()
    return InboundProcessResult(message_id=message_id, event_type=event_type, status=status_val, detail=detail)
