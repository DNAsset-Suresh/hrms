"""Domain services for Module H6 – Leave Policies, Append-Only Ledger & Medical Privacy."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h2_employees import HrEmployeeAssignments
from app.models.h5_attendance import HrHolidays
from app.models.h6_leave import (
    HrLeaveApprovals,
    HrLeaveBalanceLedger,
    HrLeaveDocuments,
    HrLeavePolicies,
    HrLeaveRequests,
    HrLeaveTypes,
)
from app.pdp.catalogue import SensitivityClass
from app.pdp.engine import ResourceContext, evaluate_policy, record_policy_decision
from app.schemas.time import (
    LeaveAccrualRequest,
    LeaveApplyRequest,
    LeaveDecideRequest,
    LeaveDocumentCreate,
    LeavePolicyCreate,
    LeaveRecommendRequest,
    LeaveTypeCreate,
)
from app.services.outbox import enqueue_outbox_event

DEFAULT_WEEKEND_WEEKDAYS = frozenset({5, 6})  # Saturday=5, Sunday=6 (or configurable)


def compute_working_days(
    from_date: date,
    to_date: date,
    *,
    holidays: set[date] | None = None,
    weekend_weekdays: frozenset[int] = frozenset({6}),  # Sunday default
) -> list[date]:
    """Return working dates in [from_date, to_date] excluding weekends and holidays (ported from leave.ts)."""
    if to_date < from_date:
        return []
    holiday_set = holidays or set()
    days: list[date] = []
    cursor = from_date
    while cursor <= to_date:
        if cursor.weekday() not in weekend_weekdays and cursor not in holiday_set:
            days.append(cursor)
        cursor += timedelta(days=1)
    return days


async def compute_ledger_balance(
    session: AsyncSession, employee_id: UUID, leave_type_id: UUID
) -> Decimal:
    """Compute available balance strictly as SUM(days) from append-only ledger (HR-FR-026)."""
    total = (
        await session.execute(
            select(func.coalesce(func.sum(HrLeaveBalanceLedger.days), Decimal("0.00"))).where(
                HrLeaveBalanceLedger.employee_id == employee_id,
                HrLeaveBalanceLedger.leave_type_id == leave_type_id,
            )
        )
    ).scalar_one()
    return Decimal(str(total))


async def create_leave_type(
    session: AsyncSession, caller: CallerIdentity, payload: LeaveTypeCreate
) -> HrLeaveTypes:
    lt = HrLeaveTypes(
        company_id=payload.company_id,
        leave_code=payload.leave_code.upper(),
        leave_name=payload.leave_name,
        is_paid=payload.is_paid,
        allows_half_day=payload.allows_half_day,
        requires_document_after_days=payload.requires_document_after_days,
        created_by_user_id=caller.user_id,
    )
    session.add(lt)
    await session.commit()
    await session.refresh(lt)
    return lt


async def create_leave_policy(
    session: AsyncSession, caller: CallerIdentity, payload: LeavePolicyCreate
) -> HrLeavePolicies:
    policy = HrLeavePolicies(
        leave_type_id=payload.leave_type_id,
        branch_id=payload.branch_id,
        employment_type=payload.employment_type,
        annual_entitlement=payload.annual_entitlement,
        accrual_frequency=payload.accrual_frequency,
        carry_forward_cap=payload.carry_forward_cap,
        encashable=payload.encashable,
        min_notice_days=payload.min_notice_days,
        approval_chain_json=payload.approval_chain_json,
        valid_from=payload.valid_from,
        valid_until=payload.valid_until,
        created_by_user_id=caller.user_id,
    )
    session.add(policy)
    await session.commit()
    await session.refresh(policy)
    return policy


async def record_leave_accrual(
    session: AsyncSession, caller: CallerIdentity, payload: LeaveAccrualRequest
) -> HrLeaveBalanceLedger:
    entry = HrLeaveBalanceLedger(
        employee_id=payload.employee_id,
        leave_type_id=payload.leave_type_id,
        entry_type="ACCRUAL",
        days=payload.days,
        effective_date=payload.effective_date,
        reason=payload.reason,
        created_by_user_id=caller.user_id,
    )
    session.add(entry)
    await session.commit()
    await session.refresh(entry)
    return entry


async def apply_leave(
    session: AsyncSession, caller: CallerIdentity, payload: LeaveApplyRequest
) -> HrLeaveRequests:
    if caller.employee_id is None:
        raise ForbiddenError("Employee profile required to apply for leave.")

    leave_type = (
        await session.execute(
            select(HrLeaveTypes).where(HrLeaveTypes.leave_type_id == payload.leave_type_id)
        )
    ).scalar_one_or_none()
    if leave_type is None:
        raise NotFoundError("Leave type")
    if payload.half_day_session is not None and not leave_type.allows_half_day:
        raise ValidationAppError(f"{leave_type.leave_code} does not allow half-day requests.")

    overlap = (
        await session.execute(
            select(HrLeaveRequests.leave_request_id).where(
                HrLeaveRequests.employee_id == caller.employee_id,
                HrLeaveRequests.request_status.in_(["PENDING", "RECOMMENDED", "APPROVED"]),
                HrLeaveRequests.from_date <= payload.to_date,
                HrLeaveRequests.to_date >= payload.from_date,
            )
        )
    ).scalar_one_or_none()
    if overlap is not None:
        raise ConflictError("Leave dates overlap an existing active or pending leave request.")

    holiday_rows = (
        await session.execute(
            select(HrHolidays.holiday_date).where(
                HrHolidays.holiday_date >= payload.from_date,
                HrHolidays.holiday_date <= payload.to_date,
                HrHolidays.is_optional.is_(False),
            )
        )
    ).scalars().all()
    working = compute_working_days(payload.from_date, payload.to_date, holidays=set(holiday_rows))
    if not working:
        raise ValidationAppError("Selected date range contains no working days.")

    days_requested = Decimal("0.50") if payload.half_day_session else Decimal(len(working))
    balance = await compute_ledger_balance(session, caller.employee_id, payload.leave_type_id)
    is_lop = False
    if leave_type.is_paid and balance < days_requested:
        if not payload.confirm_loss_of_pay:
            raise ValidationAppError(
                f"Insufficient leave balance ({balance} available, {days_requested} requested); confirm loss of pay."
            )
        is_lop = True
    elif not leave_type.is_paid:
        is_lop = True

    req = HrLeaveRequests(
        employee_id=caller.employee_id,
        leave_type_id=payload.leave_type_id,
        from_date=payload.from_date,
        to_date=payload.to_date,
        half_day_session=payload.half_day_session,
        days_requested=days_requested,
        reason=payload.reason,
        is_loss_of_pay=is_lop,
        request_status="PENDING",
        created_by_user_id=caller.user_id,
    )
    session.add(req)
    await session.commit()
    await session.refresh(req)
    return req


async def recommend_leave(
    session: AsyncSession,
    caller: CallerIdentity,
    leave_request_id: UUID,
    payload: LeaveRecommendRequest,
) -> HrLeaveRequests:
    req = (
        await session.execute(
            select(HrLeaveRequests).where(HrLeaveRequests.leave_request_id == leave_request_id)
        )
    ).scalar_one_or_none()
    if req is None:
        raise NotFoundError("Leave request")
    if req.employee_id == caller.employee_id:
        raise ForbiddenError("Segregation of duties: cannot recommend own leave.", code="SOD_VIOLATION")
    if req.request_status != "PENDING":
        raise ConflictError("Only PENDING leave requests can be recommended.")

    req.request_status = "RECOMMENDED" if payload.decision == "RECOMMENDED" else "REJECTED"
    session.add(
        HrLeaveApprovals(
            leave_request_id=req.leave_request_id,
            step_type="RECOMMEND",
            actor_user_id=caller.user_id,
            decision=payload.decision,
            comment=payload.comment,
            decided_at=datetime.now(timezone.utc),
        )
    )
    await session.commit()
    await session.refresh(req)
    return req


async def decide_leave(
    session: AsyncSession,
    caller: CallerIdentity,
    leave_request_id: UUID,
    payload: LeaveDecideRequest,
) -> HrLeaveRequests:
    req = (
        await session.execute(
            select(HrLeaveRequests).where(HrLeaveRequests.leave_request_id == leave_request_id)
        )
    ).scalar_one_or_none()
    if req is None:
        raise NotFoundError("Leave request")
    if req.employee_id == caller.employee_id:
        raise ForbiddenError("Segregation of duties: cannot approve own leave.", code="SOD_VIOLATION")
    if req.request_status not in {"PENDING", "RECOMMENDED"}:
        raise ConflictError("Leave request has already been finalised.")

    now = datetime.now(timezone.utc)
    req.request_status = payload.decision
    session.add(
        HrLeaveApprovals(
            leave_request_id=req.leave_request_id,
            step_type="APPROVE",
            actor_user_id=caller.user_id,
            decision=payload.decision,
            comment=payload.comment,
            decided_at=now,
        )
    )

    if payload.decision == "APPROVED":
        if not req.is_loss_of_pay:
            session.add(
                HrLeaveBalanceLedger(
                    employee_id=req.employee_id,
                    leave_type_id=req.leave_type_id,
                    entry_type="AVAILED",
                    days=-req.days_requested,
                    leave_request_id=req.leave_request_id,
                    effective_date=req.from_date,
                    reason="Leave approved",
                    created_by_user_id=caller.user_id,
                )
            )
        enqueue_outbox_event(
            session,
            aggregate_type="LEAVE_REQUEST",
            aggregate_id=req.leave_request_id,
            event_type="LeaveApproved",
            payload={
                "leave_request_id": req.leave_request_id,
                "employee_id": req.employee_id,
                "from_date": req.from_date.isoformat(),
                "to_date": req.to_date.isoformat(),
                "days_requested": str(req.days_requested),
                "is_loss_of_pay": req.is_loss_of_pay,
            },
        )

    await session.commit()
    await session.refresh(req)
    return req


async def cancel_leave(
    session: AsyncSession, caller: CallerIdentity, leave_request_id: UUID
) -> HrLeaveRequests:
    req = (
        await session.execute(
            select(HrLeaveRequests).where(HrLeaveRequests.leave_request_id == leave_request_id)
        )
    ).scalar_one_or_none()
    if req is None:
        raise NotFoundError("Leave request")
    if req.employee_id != caller.employee_id and "HR_ADMIN" not in caller.roles:
        raise ForbiddenError("Only the employee or HR Admin can cancel this leave request.")
    if req.request_status in {"CANCELLED", "REJECTED"}:
        raise ConflictError("Leave request is already closed.")

    was_approved = req.request_status == "APPROVED"
    req.request_status = "CANCELLED"
    if was_approved:
        if not req.is_loss_of_pay:
            session.add(
                HrLeaveBalanceLedger(
                    employee_id=req.employee_id,
                    leave_type_id=req.leave_type_id,
                    entry_type="CANCELLED",
                    days=req.days_requested,
                    leave_request_id=req.leave_request_id,
                    effective_date=req.from_date,
                    reason="Approved leave cancelled",
                    created_by_user_id=caller.user_id,
                )
            )
        enqueue_outbox_event(
            session,
            aggregate_type="LEAVE_REQUEST",
            aggregate_id=req.leave_request_id,
            event_type="LeaveCancelled",
            payload={"leave_request_id": req.leave_request_id, "employee_id": req.employee_id},
        )

    await session.commit()
    await session.refresh(req)
    return req


async def attach_leave_document(
    session: AsyncSession, caller: CallerIdentity, leave_request_id: UUID, payload: LeaveDocumentCreate
) -> HrLeaveDocuments:
    req = (
        await session.execute(
            select(HrLeaveRequests).where(HrLeaveRequests.leave_request_id == leave_request_id)
        )
    ).scalar_one_or_none()
    if req is None:
        raise NotFoundError("Leave request")
    if req.employee_id != caller.employee_id and "HR_ADMIN" not in caller.roles:
        raise ForbiddenError("Cannot attach documents to another employee's leave request.")

    sens_class: SensitivityClass = "RESTRICTED_MEDICAL" if payload.is_medical else "CONFIDENTIAL"
    doc = HrLeaveDocuments(
        leave_request_id=leave_request_id,
        document_id=payload.document_id,
        sensitivity_class=sens_class,
        created_by_user_id=caller.user_id,
    )
    session.add(doc)
    await session.commit()
    await session.refresh(doc)
    return doc


async def read_leave_document(
    session: AsyncSession,
    caller: CallerIdentity,
    leave_document_id: UUID,
    purpose: str | None,
) -> HrLeaveDocuments:
    doc = (
        await session.execute(
            select(HrLeaveDocuments).where(HrLeaveDocuments.leave_document_id == leave_document_id)
        )
    ).scalar_one_or_none()
    if doc is None:
        raise NotFoundError("Leave document")

    req = (
        await session.execute(
            select(HrLeaveRequests).where(HrLeaveRequests.leave_request_id == doc.leave_request_id)
        )
    ).scalar_one()
    assignment = (
        await session.execute(
            select(HrEmployeeAssignments).where(
                HrEmployeeAssignments.employee_id == req.employee_id,
                HrEmployeeAssignments.is_primary.is_(True),
                HrEmployeeAssignments.valid_until.is_(None),
            )
        )
    ).scalar_one_or_none()

    action = (
        "self.view"
        if caller.employee_id == req.employee_id
        else ("medical_records.view" if doc.sensitivity_class == "RESTRICTED_MEDICAL" else "leave.view")
    )
    res = ResourceContext(
        resource_type="LEAVE_DOCUMENT",
        company_id=caller.company_id,
        sensitivity_class=doc.sensitivity_class,  # type: ignore[arg-type]
        resource_id=doc.leave_document_id,
        branch_id=assignment.branch_id if assignment else None,
        department_id=assignment.department_id if assignment else None,
        owner_employee_id=req.employee_id,
    )
    verdict = evaluate_policy(caller, res, action, channel="API", purpose=purpose)
    await record_policy_decision(
        session,
        caller=caller,
        resource=res,
        action=action,
        channel="API",
        purpose=purpose,
        result=verdict,
    )
    await session.commit()
    if verdict.decision != "ALLOW":
        raise ForbiddenError(verdict.detail, code=verdict.reason_code)
    return doc
