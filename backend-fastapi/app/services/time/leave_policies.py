"""Submodule B5.3a — Leave types, policies, accruals, working-days & balance ledger (Module H6)."""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ForbiddenError, NotFoundError
from app.models.h2_employees import HrEmployees
from app.models.h6_leave import (
    HrLeaveBalanceLedger,
    HrLeavePolicies,
    HrLeaveRequests,
    HrLeaveTypes,
)
from app.schemas.time import LeaveAccrualRequest, LeavePolicyCreate, LeaveTypeCreate
from app.services.employee.directory import load_employee_and_primary_assignment
from app.services.organisation.shared_offices import load_branch_in_company

DEFAULT_WEEKEND_WEEKDAYS = frozenset({5, 6})


def compute_working_days(
    from_date: date,
    to_date: date,
    *,
    holidays: set[date] | None = None,
    weekend_weekdays: frozenset[int] = frozenset({6}),
) -> list[date]:
    """Return working dates in [from_date, to_date] excluding weekends and holidays."""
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


async def load_leave_request_in_company(
    session: AsyncSession,
    leave_request_id: UUID,
    company_id: UUID,
    *,
    for_update: bool = False,
) -> HrLeaveRequests:
    """Load a leave request verified inside company scope, optionally locked for update."""
    stmt = (
        select(HrLeaveRequests)
        .join(HrEmployees, HrEmployees.employee_id == HrLeaveRequests.employee_id)
        .where(
            HrLeaveRequests.leave_request_id == leave_request_id,
            HrEmployees.company_id == company_id,
        )
    )
    if for_update:
        stmt = stmt.with_for_update()
    req = (await session.execute(stmt)).scalar_one_or_none()
    if req is None:
        raise NotFoundError("Leave request")
    return req


async def create_leave_type(
    session: AsyncSession, caller: CallerIdentity, payload: LeaveTypeCreate
) -> HrLeaveTypes:
    """Create a leave type in caller's company."""
    if payload.company_id != caller.company_id:
        raise ForbiddenError("Cannot create leave types in another company.")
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
    """Create an effective-dated leave policy scoped to caller's company leave type."""
    lt = (
        await session.execute(
            select(HrLeaveTypes.leave_type_id).where(
                HrLeaveTypes.leave_type_id == payload.leave_type_id,
                HrLeaveTypes.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if lt is None:
        raise NotFoundError("Leave type")
    if payload.branch_id is not None:
        await load_branch_in_company(session, payload.branch_id, caller.company_id)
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
    """Append an ACCRUAL entry after verifying employee and leave type belong to caller's company."""
    await load_employee_and_primary_assignment(session, payload.employee_id, company_id=caller.company_id)
    lt = (
        await session.execute(
            select(HrLeaveTypes.leave_type_id).where(
                HrLeaveTypes.leave_type_id == payload.leave_type_id,
                HrLeaveTypes.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if lt is None:
        raise NotFoundError("Leave type")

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
