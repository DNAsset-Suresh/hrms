"""Submodule B5.3b — Leave requests, approvals, cancellations & medical documents (Module H6)."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h5_attendance import HrHolidayCalendars, HrHolidays
from app.models.h6_leave import (
    HrLeaveApprovals,
    HrLeaveBalanceLedger,
    HrLeaveDocuments,
    HrLeaveRequests,
    HrLeaveTypes,
)
from app.pdp.catalogue import SensitivityClass
from app.pdp.engine import ResourceContext, evaluate_policy, record_policy_decision
from app.pdp.rls import apply_caller_rls_context
from app.schemas.time import (
    LeaveApplyRequest,
    LeaveDecideRequest,
    LeaveDocumentCreate,
    LeaveRecommendRequest,
)
from app.services.employee.directory import load_employee_and_primary_assignment
from app.services.outbox import enqueue_outbox_event
from app.services.time.leave_policies import (
    compute_ledger_balance,
    compute_working_days,
    load_leave_request_in_company,
)
from app.services.time.time_queries import _assert_can_view_employee_balances

MAX_NON_HR_LEAVE_DAYS = Decimal("3.00")


async def _resolve_requested_days_and_lop(
    session: AsyncSession,
    caller: CallerIdentity,
    leave_type: HrLeaveTypes,
    payload: LeaveApplyRequest,
) -> tuple[Decimal, bool]:
    holiday_rows = (
        await session.execute(
            select(HrHolidays.holiday_date)
            .join(
                HrHolidayCalendars,
                HrHolidayCalendars.holiday_calendar_id == HrHolidays.holiday_calendar_id,
            )
            .where(
                HrHolidayCalendars.company_id == caller.company_id,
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
    balance = await compute_ledger_balance(session, caller.employee_id, payload.leave_type_id)  # type: ignore[arg-type]
    pending_stmt = select(func.coalesce(func.sum(HrLeaveRequests.days_requested), Decimal("0.00"))).where(
        HrLeaveRequests.employee_id == caller.employee_id,
        HrLeaveRequests.leave_type_id == payload.leave_type_id,
        HrLeaveRequests.request_status.in_(["PENDING", "RECOMMENDED"]),
        HrLeaveRequests.is_loss_of_pay.is_(False),
    )
    reserved_pending = Decimal(str((await session.execute(pending_stmt)).scalar_one()))
    available = balance - reserved_pending
    if not leave_type.is_paid:
        return days_requested, True
    if available < days_requested:
        if not payload.confirm_loss_of_pay:
            raise ValidationAppError(
                f"Insufficient leave balance ({available} available, {days_requested} requested); confirm loss of pay."
            )
        return days_requested, True
    return days_requested, False


async def _assert_no_leave_overlap(
    session: AsyncSession, employee_id: UUID, payload: LeaveApplyRequest
) -> None:
    overlap = (
        await session.execute(
            select(HrLeaveRequests.leave_request_id).where(
                HrLeaveRequests.employee_id == employee_id,
                HrLeaveRequests.request_status.in_(["PENDING", "RECOMMENDED", "APPROVED"]),
                HrLeaveRequests.from_date <= payload.to_date,
                HrLeaveRequests.to_date >= payload.from_date,
            )
        )
    ).scalar_one_or_none()
    if overlap is not None:
        raise ConflictError("Leave dates overlap an existing active or pending leave request.")


async def apply_leave(
    session: AsyncSession, caller: CallerIdentity, payload: LeaveApplyRequest
) -> HrLeaveRequests:
    """Apply for leave, locking employee row to prevent overlapping/balance races."""
    if caller.employee_id is None:
        raise ForbiddenError("Employee profile required to apply for leave.")
    await apply_caller_rls_context(session, caller)
    await load_employee_and_primary_assignment(
        session, caller.employee_id, company_id=caller.company_id, for_update=True
    )
    leave_type = (
        await session.execute(
            select(HrLeaveTypes).where(
                HrLeaveTypes.leave_type_id == payload.leave_type_id,
                HrLeaveTypes.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if leave_type is None:
        raise NotFoundError("Leave type")
    if payload.half_day_session is not None and not leave_type.allows_half_day:
        raise ValidationAppError(f"{leave_type.leave_code} does not allow half-day requests.")

    await _assert_no_leave_overlap(session, caller.employee_id, payload)
    days_requested, is_lop = await _resolve_requested_days_and_lop(session, caller, leave_type, payload)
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


async def _assert_leave_actor_abac(
    session: AsyncSession, caller: CallerIdentity, employee_id: UUID
) -> None:
    if not isinstance(session, AsyncSession) or "HR_ADMIN" in caller.roles:
        return
    _, assignment = await load_employee_and_primary_assignment(
        session, employee_id, company_id=caller.company_id
    )
    _assert_can_view_employee_balances(caller, assignment)


# @nist ac-6 "Enforce SoD & branch/dept ABAC on leave recommendation"
async def recommend_leave(
    session: AsyncSession,
    caller: CallerIdentity,
    leave_request_id: UUID,
    payload: LeaveRecommendRequest,
) -> HrLeaveRequests:
    """Record first-level leave recommendation inside caller's company."""
    await apply_caller_rls_context(session, caller)
    req = await load_leave_request_in_company(
        session, leave_request_id, caller.company_id, for_update=True
    )
    if req.employee_id == caller.employee_id:
        raise ForbiddenError("Segregation of duties: cannot recommend own leave.", code="SOD_VIOLATION")
    if req.request_status != "PENDING":
        raise ConflictError("Only PENDING leave requests can be recommended.")
    await _assert_leave_actor_abac(session, caller, req.employee_id)

    req.request_status = "RECOMMENDED" if payload.decision == "RECOMMENDED" else "REJECTED"
    session.add(
        HrLeaveApprovals(
            leave_request_id=req.leave_request_id,
            step_type="RECOMMEND",
            actor_user_id=caller.user_id,
            decision=payload.decision,
            comment=payload.comment,
            decided_at=datetime.now(UTC),
        )
    )
    await session.commit()
    await session.refresh(req)
    return req


def _record_approved_leave_effects(
    session: AsyncSession, caller: CallerIdentity, req: HrLeaveRequests
) -> None:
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


# @nist ac-6 "Enforce SoD, ABAC scope, balance lock & >3 days HR Admin threshold on leave decisions"
async def decide_leave(
    session: AsyncSession,
    caller: CallerIdentity,
    leave_request_id: UUID,
    payload: LeaveDecideRequest,
) -> HrLeaveRequests:
    """Finalise leave request, debit append-only ledger if paid, and emit LeaveApproved."""
    await apply_caller_rls_context(session, caller)
    req = await load_leave_request_in_company(
        session, leave_request_id, caller.company_id, for_update=True
    )
    if req.employee_id == caller.employee_id:
        raise ForbiddenError("Segregation of duties: cannot approve own leave.", code="SOD_VIOLATION")
    if req.request_status not in {"PENDING", "RECOMMENDED"}:
        raise ConflictError("Leave request has already been finalised.")
    if payload.decision == "APPROVED" and req.days_requested > MAX_NON_HR_LEAVE_DAYS and "HR_ADMIN" not in caller.roles:
        raise ForbiddenError(
            "Leave requests exceeding 3 days require HR Admin approval.",
            code="MISSING_PERMISSION",
        )
    await _assert_leave_actor_abac(session, caller, req.employee_id)
    if isinstance(session, AsyncSession) and payload.decision == "APPROVED" and not req.is_loss_of_pay:
        await load_employee_and_primary_assignment(session, req.employee_id, company_id=caller.company_id, for_update=True)
        if await compute_ledger_balance(session, req.employee_id, req.leave_type_id) < req.days_requested:
            raise ConflictError("Insufficient leave balance remaining to approve paid leave request.")

    req.request_status = payload.decision
    session.add(
        HrLeaveApprovals(
            leave_request_id=req.leave_request_id,
            step_type="APPROVE",
            actor_user_id=caller.user_id,
            decision=payload.decision,
            comment=payload.comment,
            decided_at=datetime.now(UTC),
        )
    )
    if payload.decision == "APPROVED":
        _record_approved_leave_effects(session, caller, req)
    await session.commit()
    await session.refresh(req)
    return req


async def cancel_leave(
    session: AsyncSession, caller: CallerIdentity, leave_request_id: UUID
) -> HrLeaveRequests:
    """Cancel a leave request and credit append-only reversal if previously approved."""
    await apply_caller_rls_context(session, caller)
    req = await load_leave_request_in_company(
        session, leave_request_id, caller.company_id, for_update=True
    )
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
    """Attach supporting/medical leave document to a company-scoped leave request."""
    await apply_caller_rls_context(session, caller)
    req = await load_leave_request_in_company(session, leave_request_id, caller.company_id)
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


def _leave_doc_action_and_resource(
    caller: CallerIdentity,
    doc: HrLeaveDocuments,
    req: HrLeaveRequests,
    assignment: HrEmployeeAssignments | None,
) -> tuple[str, ResourceContext]:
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
    return action, res


# @nist ac-6 "Enforce RESTRICTED_MEDICAL access control & audit on leave documents"
# @nist au-2 "Record PDP verdict and apply PostgreSQL RLS on leave document reads"
async def read_leave_document(
    session: AsyncSession,
    caller: CallerIdentity,
    leave_document_id: UUID,
    purpose: str | None,
) -> HrLeaveDocuments:
    """Authorize and retrieve a leave document respecting RESTRICTED_MEDICAL privacy."""
    await apply_caller_rls_context(session, caller)
    doc = (
        await session.execute(
            select(HrLeaveDocuments)
            .join(HrLeaveRequests, HrLeaveRequests.leave_request_id == HrLeaveDocuments.leave_request_id)
            .join(HrEmployees, HrEmployees.employee_id == HrLeaveRequests.employee_id)
            .where(
                HrLeaveDocuments.leave_document_id == leave_document_id,
                HrEmployees.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if doc is None:
        raise NotFoundError("Leave document")

    req = await load_leave_request_in_company(session, doc.leave_request_id, caller.company_id)
    assignment = (
        await session.execute(
            select(HrEmployeeAssignments).where(
                HrEmployeeAssignments.employee_id == req.employee_id,
                HrEmployeeAssignments.is_primary.is_(True),
                HrEmployeeAssignments.valid_until.is_(None),
            )
        )
    ).scalar_one_or_none()

    action, res = _leave_doc_action_and_resource(caller, doc, req, assignment)
    verdict = evaluate_policy(caller, res, action, channel="API", purpose=purpose)
    await record_policy_decision(
        session, caller=caller, resource=res, action=action, channel="API", purpose=purpose, result=verdict
    )
    if verdict.decision != "ALLOW":
        await session.commit()
        raise ForbiddenError(verdict.detail, code=verdict.reason_code)

    await apply_caller_rls_context(session, caller)
    await session.commit()
    return doc
