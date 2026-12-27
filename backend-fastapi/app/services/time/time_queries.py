"""Read/list query helpers for Attendance (H5) and Leave (H6) with ABAC & PG19 RLS scoping."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import false, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ForbiddenError
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h5_attendance import (
    HrAttendanceExceptions,
    HrAttendancePeriods,
    HrAttendanceRecords,
    HrAttendanceRegularisations,
    HrHolidayCalendars,
    HrHolidays,
    HrShiftAssignments,
    HrShifts,
)
from app.models.h6_leave import (
    HrLeaveBalanceLedger,
    HrLeavePolicies,
    HrLeaveRequests,
    HrLeaveTypes,
)
from app.pdp.rls import apply_caller_rls_context
from app.schemas.time import LeaveBalanceSummaryOut
from app.services.employee.directory import load_employee_and_primary_assignment
from app.services.organisation.shared_offices import load_branch_in_company


def _join_primary_assignment(stmt: Any) -> Any:
    return stmt.outerjoin(
        HrEmployeeAssignments,
        (HrEmployeeAssignments.employee_id == HrEmployees.employee_id)
        & (HrEmployeeAssignments.is_primary.is_(True))
        & (HrEmployeeAssignments.valid_until.is_(None)),
    )


def _apply_time_abac_scope(stmt: Any, caller: CallerIdentity, *, allow_hr_all: bool = True) -> Any:
    roles = set(caller.roles)
    if allow_hr_all and (roles & {"HR_ADMIN", "COO", "CEO"}):
        return stmt
    if roles & {"DEPARTMENT_HEAD", "DEPARTMENT_MANAGER", "BRANCH_DEPT_MANAGER"}:
        return stmt.where(
            HrEmployeeAssignments.department_id.in_(caller.department_subtree_ids)
            if caller.department_subtree_ids
            else false()
        )
    if roles & {"TEAM_LEAD", "BRANCH_SUPERVISOR", "BRANCH_TEAM_LEAD"}:
        return stmt.where(
            HrEmployeeAssignments.team_id.in_(caller.team_ids) if caller.team_ids else false()
        )
    if roles & {"BRANCH_MANAGER", "ASSOCIATE_FINANCE_OFFICER", "ASSOCIATE_LEGAL_OFFICER"}:
        return stmt.where(
            HrEmployeeAssignments.branch_id.in_(caller.assigned_branch_ids)
            if caller.assigned_branch_ids
            else false()
        )
    if caller.employee_id is not None:
        return stmt.where(HrEmployees.employee_id == caller.employee_id)
    return stmt.where(false())


async def list_shifts(
    session: AsyncSession, company_id: UUID, *, limit: int = 100, offset: int = 0
) -> list[HrShifts]:
    stmt = select(HrShifts).where(HrShifts.company_id == company_id).order_by(HrShifts.shift_code.asc())
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


def _assert_shift_query_scope(
    caller: CallerIdentity, branch_id: UUID | None, employee_id: UUID | None
) -> None:
    roles = set(caller.roles)
    if roles & {"HR_ADMIN", "COO", "CEO"}:
        return
    if roles & {"BRANCH_MANAGER", "BRANCH_SUPERVISOR", "DEPARTMENT_HEAD", "DEPARTMENT_MANAGER"}:
        if branch_id is not None and branch_id not in caller.assigned_branch_ids:
            raise ForbiddenError("Cannot view shift assignments outside assigned branch scope.", code="OUT_OF_SCOPE")
        return
    if branch_id is not None:
        raise ForbiddenError("Cannot query branch shift assignments.", code="OUT_OF_SCOPE")
    if employee_id is not None and employee_id != caller.employee_id:
        raise ForbiddenError("You can only view your own shift assignments.", code="OUT_OF_SCOPE")


async def list_shift_assignments(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    branch_id: UUID | None = None,
    employee_id: UUID | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrShiftAssignments]:
    await apply_caller_rls_context(session, caller)
    _assert_shift_query_scope(caller, branch_id, employee_id)
    stmt = (
        select(HrShiftAssignments)
        .join(HrShifts, HrShifts.shift_id == HrShiftAssignments.shift_id)
        .where(HrShifts.company_id == caller.company_id)
        .order_by(HrShiftAssignments.valid_from.desc())
    )
    if "HR_ADMIN" not in caller.roles and "COO" not in caller.roles and "CEO" not in caller.roles:
        if employee_id is not None and employee_id != caller.employee_id:
            _, assignment = await load_employee_and_primary_assignment(session, employee_id, company_id=caller.company_id)
            _assert_can_view_employee_balances(caller, assignment)
        elif "BRANCH_MANAGER" in caller.roles and caller.assigned_branch_ids:
            stmt = stmt.where((HrShiftAssignments.branch_id.in_(caller.assigned_branch_ids)) | (HrShiftAssignments.employee_id == caller.employee_id))
        elif caller.employee_id is not None:
            stmt = stmt.where(HrShiftAssignments.employee_id == caller.employee_id)
        else:
            stmt = stmt.where(false())
    if branch_id is not None:
        stmt = stmt.where(HrShiftAssignments.branch_id == branch_id)
    if employee_id is not None:
        stmt = stmt.where(HrShiftAssignments.employee_id == employee_id)
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def list_holiday_calendars(
    session: AsyncSession, company_id: UUID, *, year: int | None = None, limit: int = 100, offset: int = 0
) -> list[HrHolidayCalendars]:
    stmt = (
        select(HrHolidayCalendars)
        .where(HrHolidayCalendars.company_id == company_id)
        .order_by(HrHolidayCalendars.calendar_year.desc(), HrHolidayCalendars.calendar_name.asc())
    )
    if year is not None:
        stmt = stmt.where(HrHolidayCalendars.calendar_year == year)
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def list_calendar_holidays(
    session: AsyncSession,
    caller: CallerIdentity,
    holiday_calendar_id: UUID,
    *,
    limit: int = 100,
    offset: int = 0,
) -> list[HrHolidays]:
    stmt = (
        select(HrHolidays)
        .join(HrHolidayCalendars, HrHolidayCalendars.holiday_calendar_id == HrHolidays.holiday_calendar_id)
        .where(
            HrHolidays.holiday_calendar_id == holiday_calendar_id,
            HrHolidayCalendars.company_id == caller.company_id,
        )
        .order_by(HrHolidays.holiday_date.asc())
    )
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def list_attendance_periods(
    session: AsyncSession,
    company_id: UUID,
    *,
    locked: bool | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrAttendancePeriods]:
    stmt = (
        select(HrAttendancePeriods)
        .where(HrAttendancePeriods.company_id == company_id)
        .order_by(HrAttendancePeriods.period_start.desc())
    )
    if locked is True:
        stmt = stmt.where(HrAttendancePeriods.locked_at.is_not(None))
    elif locked is False:
        stmt = stmt.where(HrAttendancePeriods.locked_at.is_(None))
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def list_attendance_records(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    employee_id: UUID | None = None,
    from_date: date | None = None,
    to_date: date | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrAttendanceRecords]:
    await apply_caller_rls_context(session, caller)
    stmt = (
        _join_primary_assignment(
            select(HrAttendanceRecords).join(HrEmployees, HrEmployees.employee_id == HrAttendanceRecords.employee_id)
        )
        .where(HrEmployees.company_id == caller.company_id)
        .order_by(HrAttendanceRecords.work_date.desc(), HrAttendanceRecords.attendance_record_id)
    )
    stmt = _apply_time_abac_scope(stmt, caller)
    if employee_id is not None:
        stmt = stmt.where(HrAttendanceRecords.employee_id == employee_id)
    if from_date is not None:
        stmt = stmt.where(HrAttendanceRecords.work_date >= from_date)
    if to_date is not None:
        stmt = stmt.where(HrAttendanceRecords.work_date <= to_date)
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def list_attendance_exceptions(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    branch_id: UUID | None = None,
    review_status: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrAttendanceExceptions]:
    await apply_caller_rls_context(session, caller)
    if branch_id is not None:
        await load_branch_in_company(session, branch_id, caller.company_id)
    stmt = (
        select(HrAttendanceExceptions)
        .join(HrAttendanceRecords, HrAttendanceRecords.attendance_record_id == HrAttendanceExceptions.attendance_record_id)
        .join(HrEmployees, HrEmployees.employee_id == HrAttendanceRecords.employee_id)
        .where(HrEmployees.company_id == caller.company_id)
        .order_by(HrAttendanceExceptions.created_at.desc())
    )
    if "HR_ADMIN" not in caller.roles and "COO" not in caller.roles:
        if caller.assigned_branch_ids:
            if branch_id is not None and branch_id not in caller.assigned_branch_ids:
                raise ForbiddenError("Cannot view exceptions outside assigned branch scope.", code="OUT_OF_SCOPE")
            stmt = stmt.where(HrAttendanceExceptions.branch_id.in_(caller.assigned_branch_ids))
        elif caller.department_subtree_ids:
            if branch_id is not None:
                raise ForbiddenError("Branch filter outside caller department scope.", code="OUT_OF_SCOPE")
            stmt = stmt.where(HrAttendanceExceptions.department_id.in_(caller.department_subtree_ids))
        else:
            return []
    if branch_id is not None:
        stmt = stmt.where(HrAttendanceExceptions.branch_id == branch_id)
    if review_status is not None:
        stmt = stmt.where(HrAttendanceExceptions.review_status == review_status)
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def list_regularisations(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    employee_id: UUID | None = None,
    request_status: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrAttendanceRegularisations]:
    await apply_caller_rls_context(session, caller)
    stmt = (
        _join_primary_assignment(
            select(HrAttendanceRegularisations)
            .join(
                HrAttendanceRecords,
                HrAttendanceRecords.attendance_record_id == HrAttendanceRegularisations.attendance_record_id,
            )
            .join(HrEmployees, HrEmployees.employee_id == HrAttendanceRecords.employee_id)
        )
        .where(HrEmployees.company_id == caller.company_id)
        .order_by(HrAttendanceRegularisations.created_at.desc())
    )
    stmt = _apply_time_abac_scope(stmt, caller)
    if employee_id is not None:
        stmt = stmt.where(HrAttendanceRecords.employee_id == employee_id)
    if request_status is not None:
        stmt = stmt.where(HrAttendanceRegularisations.request_status == request_status)
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def list_leave_types(
    session: AsyncSession, company_id: UUID, *, limit: int = 100, offset: int = 0
) -> list[HrLeaveTypes]:
    stmt = select(HrLeaveTypes).where(HrLeaveTypes.company_id == company_id).order_by(HrLeaveTypes.leave_code.asc())
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def list_leave_policies(
    session: AsyncSession,
    company_id: UUID,
    *,
    leave_type_id: UUID | None = None,
    branch_id: UUID | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrLeavePolicies]:
    stmt = (
        select(HrLeavePolicies)
        .join(HrLeaveTypes, HrLeaveTypes.leave_type_id == HrLeavePolicies.leave_type_id)
        .where(HrLeaveTypes.company_id == company_id)
        .order_by(HrLeavePolicies.valid_from.desc())
    )
    if leave_type_id is not None:
        stmt = stmt.where(HrLeavePolicies.leave_type_id == leave_type_id)
    if branch_id is not None:
        stmt = stmt.where((HrLeavePolicies.branch_id == branch_id) | (HrLeavePolicies.branch_id.is_(None)))
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def list_leave_requests(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    employee_id: UUID | None = None,
    request_status: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrLeaveRequests]:
    await apply_caller_rls_context(session, caller)
    stmt = (
        _join_primary_assignment(
            select(HrLeaveRequests).join(HrEmployees, HrEmployees.employee_id == HrLeaveRequests.employee_id)
        )
        .where(HrEmployees.company_id == caller.company_id)
        .order_by(HrLeaveRequests.created_at.desc())
    )
    stmt = _apply_time_abac_scope(stmt, caller)
    if employee_id is not None:
        stmt = stmt.where(HrLeaveRequests.employee_id == employee_id)
    if request_status is not None:
        stmt = stmt.where(HrLeaveRequests.request_status == request_status)
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


def _assert_can_view_employee_balances(
    caller: CallerIdentity, assignment: HrEmployeeAssignments | None
) -> None:
    roles = set(caller.roles)
    if roles & {"HR_ADMIN", "COO", "CEO"}:
        return
    if assignment is not None:
        if (roles & {"DEPARTMENT_HEAD", "DEPARTMENT_MANAGER", "BRANCH_DEPT_MANAGER"}) and (
            assignment.department_id in caller.department_subtree_ids
        ):
            return
        if (roles & {"TEAM_LEAD", "BRANCH_SUPERVISOR", "BRANCH_TEAM_LEAD"}) and (
            assignment.team_id in caller.team_ids
        ):
            return
        if assignment.branch_id in caller.assigned_branch_ids:
            return
    raise ForbiddenError("Cannot view leave balances outside assigned scope.", code="OUT_OF_SCOPE")


async def list_leave_balances(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    employee_id: UUID | None = None,
) -> list[LeaveBalanceSummaryOut]:
    """Return aggregated balances across all company leave types in one grouped SQL query."""
    target_emp_id = employee_id or caller.employee_id
    if target_emp_id is None:
        raise ForbiddenError("Employee profile required to query leave balances.")
    await apply_caller_rls_context(session, caller)
    if target_emp_id != caller.employee_id:
        _, assignment = await load_employee_and_primary_assignment(session, target_emp_id, company_id=caller.company_id)
        _assert_can_view_employee_balances(caller, assignment)

    leave_types = await list_leave_types(session, caller.company_id, limit=200, offset=0)
    type_ids = [lt.leave_type_id for lt in leave_types]
    sums = (
        (
            await session.execute(
                select(
                    HrLeaveBalanceLedger.leave_type_id,
                    func.coalesce(func.sum(HrLeaveBalanceLedger.days), Decimal("0.00")),
                )
                .where(
                    HrLeaveBalanceLedger.employee_id == target_emp_id,
                    HrLeaveBalanceLedger.leave_type_id.in_(type_ids),
                )
                .group_by(HrLeaveBalanceLedger.leave_type_id)
            )
        ).all()
        if type_ids
        else []
    )
    bal_by_type = {row[0]: Decimal(str(row[1])) for row in sums}
    return [
        LeaveBalanceSummaryOut(
            employee_id=target_emp_id,
            leave_type_id=lt.leave_type_id,
            leave_code=lt.leave_code,
            leave_name=lt.leave_name,
            balance_days=bal_by_type.get(lt.leave_type_id, Decimal("0.00")),
        )
        for lt in leave_types
    ]
