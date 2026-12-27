"""Scheduled R1 Time jobs: attendance exception detection & leave balance accruals."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import apply_rls_context
from app.models.h1_org import HrBranches
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h5_attendance import (
    HrAttendanceExceptions,
    HrAttendancePeriods,
    HrAttendanceRecords,
    HrHolidayCalendars,
    HrHolidays,
    HrShiftAssignments,
    HrShifts,
)
from app.models.h6_leave import HrLeaveBalanceLedger, HrLeavePolicies, HrLeaveRequests, HrLeaveTypes
from app.services.outbox import enqueue_outbox_event

LATE_HALF_DAY_MINUTES = 120


@dataclass(frozen=True)
class AttendanceDetectionSummary:
    """Summary returned by the scheduled attendance exception sweep."""

    target_date: date
    exceptions_created: int


@dataclass(frozen=True)
class LeaveAccrualSummary:
    """Summary returned by the scheduled leave accrual job."""

    effective_date: date
    entries_created: int


def _is_week_off(shift: HrShifts | None, target_date: date) -> bool:
    if not shift or not shift.week_offs:
        return False
    raw = shift.week_offs.get("days") if isinstance(shift.week_offs, dict) else shift.week_offs
    if not isinstance(raw, list):
        return False
    weekday_name = target_date.strftime("%a").upper()[:3]
    normalized = {str(item).strip().upper()[:3] for item in raw if isinstance(item, str)}
    int_days = {item for item in raw if isinstance(item, int)}
    return target_date.weekday() in int_days or weekday_name in normalized


def _resolve_shift(
    emp_id: UUID,
    assignment: HrEmployeeAssignments,
    shift_assignments: list[HrShiftAssignments],
    shifts_by_id: dict[UUID, HrShifts],
) -> HrShifts | None:
    for item in shift_assignments:
        if item.employee_id == emp_id:
            return shifts_by_id.get(item.shift_id)
    if assignment.team_id is not None:
        for item in shift_assignments:
            if item.team_id == assignment.team_id:
                return shifts_by_id.get(item.shift_id)
    for item in shift_assignments:
        if item.branch_id == assignment.branch_id:
            return shifts_by_id.get(item.shift_id)
    return None


def _add_exception_if_missing(
    session: AsyncSession,
    *,
    record: HrAttendanceRecords,
    assignment: HrEmployeeAssignments,
    exception_type: str,
    existing_keys: set[tuple[UUID, str]],
) -> bool:
    key = (record.attendance_record_id, exception_type)
    if key in existing_keys:
        return False
    existing_keys.add(key)
    exc_id = uuid4()
    exc = HrAttendanceExceptions(
        exception_id=exc_id,
        attendance_record_id=record.attendance_record_id,
        exception_type=exception_type,
        branch_id=assignment.branch_id,
        department_id=assignment.department_id,
        review_status="OPEN",
    )
    session.add(exc)
    enqueue_outbox_event(
        session,
        aggregate_type="ATTENDANCE_EXCEPTION",
        aggregate_id=exc_id,
        event_type="AttendanceExceptionDetected",
        payload={
            "exception_id": exc_id,
            "attendance_record_id": record.attendance_record_id,
            "employee_id": record.employee_id,
            "exception_type": exception_type,
            "work_date": record.work_date.isoformat(),
        },
    )
    return True


def _detect_record_anomalies(
    session: AsyncSession,
    *,
    record: HrAttendanceRecords,
    assignment: HrEmployeeAssignments,
    shift: HrShifts | None,
    existing_keys: set[tuple[UUID, str]],
    ref_date: date,
) -> int:
    created = 0
    if (
        record.check_in_at is not None
        and record.check_out_at is None
        and _add_exception_if_missing(
            session, record=record, assignment=assignment, exception_type="MISSING_PUNCH", existing_keys=existing_keys
        )
    ):
        created += 1
    if shift is not None and record.check_in_at is not None:
        shift_start = datetime.combine(ref_date, shift.start_time, tzinfo=UTC)
        grace_cutoff = shift_start + timedelta(minutes=shift.grace_minutes)
        if record.check_in_at > grace_cutoff:
            late_minutes = int((record.check_in_at - shift_start).total_seconds() // 60)
            if late_minutes >= LATE_HALF_DAY_MINUTES and record.day_status == "PRESENT":
                record.day_status = "HALF_DAY"
            if _add_exception_if_missing(
                session, record=record, assignment=assignment, exception_type="LATE", existing_keys=existing_keys
            ):
                created += 1
    return created


async def _load_period_leave_and_holidays(
    session: AsyncSession, ref_date: date
) -> tuple[dict[UUID, HrAttendancePeriods], set[UUID], set[UUID], dict[UUID, UUID]]:
    periods = (
        await session.execute(
            select(HrAttendancePeriods).where(
                HrAttendancePeriods.locked_at.is_(None),
                HrAttendancePeriods.period_start <= ref_date,
                HrAttendancePeriods.period_end >= ref_date,
            )
        )
    ).scalars().all()
    leave_emps = set(
        (
            await session.execute(
                select(HrLeaveRequests.employee_id).where(
                    HrLeaveRequests.request_status == "APPROVED",
                    HrLeaveRequests.from_date <= ref_date,
                    HrLeaveRequests.to_date >= ref_date,
                )
            )
        )
        .scalars()
        .all()
    )
    holiday_cals = set(
        (
            await session.execute(
                select(HrHolidays.holiday_calendar_id).where(
                    HrHolidays.holiday_date == ref_date, HrHolidays.is_optional.is_(False)
                )
            )
        )
        .scalars()
        .all()
    )
    company_cals = {
        c.company_id: c.holiday_calendar_id
        for c in (
            await session.execute(select(HrHolidayCalendars).where(HrHolidayCalendars.calendar_year == ref_date.year))
        )
        .scalars()
        .all()
    }
    return {p.company_id: p for p in periods}, leave_emps, holiday_cals, company_cals


async def _load_assignments_and_shifts(
    session: AsyncSession, ref_date: date
) -> tuple[dict[UUID, HrEmployeeAssignments], list[HrShiftAssignments], dict[UUID, HrShifts]]:
    assigns = {
        a.employee_id: a
        for a in (
            await session.execute(
                select(HrEmployeeAssignments).where(
                    HrEmployeeAssignments.is_primary.is_(True),
                    HrEmployeeAssignments.valid_from <= ref_date,
                    (HrEmployeeAssignments.valid_until.is_(None) | (HrEmployeeAssignments.valid_until >= ref_date)),
                )
            )
        )
        .scalars()
        .all()
    }
    shift_assigns = list(
        (
            await session.execute(
                select(HrShiftAssignments).where(
                    HrShiftAssignments.valid_from <= ref_date,
                    (HrShiftAssignments.valid_until.is_(None) | (HrShiftAssignments.valid_until >= ref_date)),
                )
            )
        )
        .scalars()
        .all()
    )
    shifts = {s.shift_id: s for s in (await session.execute(select(HrShifts))).scalars().all()}
    return assigns, shift_assigns, shifts


async def _load_day_records_and_exceptions(
    session: AsyncSession, ref_date: date
) -> tuple[dict[UUID, HrAttendanceRecords], set[tuple[UUID, str]]]:
    records = {
        r.employee_id: r
        for r in (
            await session.execute(select(HrAttendanceRecords).where(HrAttendanceRecords.work_date == ref_date))
        )
        .scalars()
        .all()
    }
    existing_keys = {
        (e.attendance_record_id, e.exception_type)
        for e in (
            await session.execute(
                select(HrAttendanceExceptions)
                .join(
                    HrAttendanceRecords,
                    HrAttendanceRecords.attendance_record_id == HrAttendanceExceptions.attendance_record_id,
                )
                .where(HrAttendanceRecords.work_date == ref_date)
            )
        )
        .scalars()
        .all()
    }
    return records, existing_keys


async def _evaluate_employee_attendance(
    session: AsyncSession,
    *,
    emp: HrEmployees,
    assignment: HrEmployeeAssignments,
    period: HrAttendancePeriods,
    shift: HrShifts | None,
    record: HrAttendanceRecords | None,
    existing_keys: set[tuple[UUID, str]],
    ref_date: date,
) -> int:
    if record is None:
        record = HrAttendanceRecords(
            employee_id=emp.employee_id,
            work_date=ref_date,
            source="DEVICE",
            day_status="ABSENT",
            attendance_period_id=period.attendance_period_id,
        )
        session.add(record)
        await session.flush()
        return int(
            _add_exception_if_missing(
                session, record=record, assignment=assignment, exception_type="ABSENT", existing_keys=existing_keys
            )
        )
    return _detect_record_anomalies(
        session, record=record, assignment=assignment, shift=shift, existing_keys=existing_keys, ref_date=ref_date
    )


async def detect_attendance_exceptions(
    session: AsyncSession, *, target_date: date | None = None
) -> AttendanceDetectionSummary:
    """Detect ABSENT, MISSING_PUNCH, and LATE (>120m half-day) attendance exceptions idempotently."""
    await apply_rls_context(session, bypass_rls=True)
    ref_date = target_date or (datetime.now(UTC).date() - timedelta(days=1))
    period_by_company, leave_emps, holiday_cals, company_cals = await _load_period_leave_and_holidays(session, ref_date)
    if not period_by_company:
        return AttendanceDetectionSummary(target_date=ref_date, exceptions_created=0)

    assign_by_emp, shift_assigns, shifts = await _load_assignments_and_shifts(session, ref_date)
    records_by_emp, existing_keys = await _load_day_records_and_exceptions(session, ref_date)
    branches = {b.branch_id: b for b in (await session.execute(select(HrBranches))).scalars().all()}
    employees = (
        await session.execute(
            select(HrEmployees).where(
                HrEmployees.company_id.in_(list(period_by_company.keys())),
                HrEmployees.employee_status.in_(("ACTIVE", "ON_NOTICE")),
                HrEmployees.joining_date <= ref_date,
            )
        )
    ).scalars().all()

    created = 0
    for emp in employees:
        assignment = assign_by_emp.get(emp.employee_id)
        if assignment is None or emp.employee_id in leave_emps:
            continue
        branch = branches.get(assignment.branch_id)
        cal_id = (branch.holiday_calendar_id if branch else None) or company_cals.get(emp.company_id)
        if cal_id in holiday_cals:
            continue
        shift = _resolve_shift(emp.employee_id, assignment, shift_assigns, shifts)
        if _is_week_off(shift, ref_date):
            continue
        created += await _evaluate_employee_attendance(
            session,
            emp=emp,
            assignment=assignment,
            period=period_by_company[emp.company_id],
            shift=shift,
            record=records_by_emp.get(emp.employee_id),
            existing_keys=existing_keys,
            ref_date=ref_date,
        )
    await session.commit()
    return AttendanceDetectionSummary(target_date=ref_date, exceptions_created=created)


def _accrual_days_if_due(policy: HrLeavePolicies, ref_date: date) -> Decimal | None:
    if policy.accrual_frequency == "MONTHLY" and ref_date.day == 1:
        return (policy.annual_entitlement / Decimal(12)).quantize(Decimal("0.01"))
    if policy.accrual_frequency == "QUARTERLY" and ref_date.day == 1 and ref_date.month in (1, 4, 7, 10):
        return (policy.annual_entitlement / Decimal(4)).quantize(Decimal("0.01"))
    if policy.accrual_frequency == "YEARLY" and ref_date.day == 1 and ref_date.month == 1:
        return policy.annual_entitlement.quantize(Decimal("0.01"))
    return None


def _select_employee_policy(
    emp: HrEmployees, branch_id: UUID | None, candidates: list[tuple[HrLeavePolicies, Decimal]]
) -> tuple[HrLeavePolicies, Decimal] | None:
    best: tuple[int, HrLeavePolicies, Decimal] | None = None
    for policy, amount in candidates:
        if policy.branch_id is not None and policy.branch_id != branch_id:
            continue
        if policy.employment_type is not None and policy.employment_type != emp.employment_type:
            continue
        score = int(policy.branch_id is not None) * 2 + int(policy.employment_type is not None)
        if best is None or score > best[0]:
            best = (score, policy, amount)
    return (best[1], best[2]) if best else None


async def _load_due_policies(
    session: AsyncSession, ref_date: date
) -> dict[tuple[UUID, UUID], list[tuple[HrLeavePolicies, Decimal]]]:
    rows = (
        await session.execute(
            select(HrLeavePolicies, HrLeaveTypes.company_id)
            .join(HrLeaveTypes, HrLeaveTypes.leave_type_id == HrLeavePolicies.leave_type_id)
            .where(
                HrLeavePolicies.valid_from <= ref_date,
                (HrLeavePolicies.valid_until.is_(None) | (HrLeavePolicies.valid_until >= ref_date)),
            )
        )
    ).all()
    due: dict[tuple[UUID, UUID], list[tuple[HrLeavePolicies, Decimal]]] = {}
    for policy, company_id in rows:
        amount = _accrual_days_if_due(policy, ref_date)
        if amount is not None and amount > Decimal("0.00"):
            due.setdefault((company_id, policy.leave_type_id), []).append((policy, amount))
    return due


async def _load_accrual_context(
    session: AsyncSession, ref_date: date
) -> tuple[set[tuple[UUID, UUID]], dict[UUID, UUID], list[HrEmployees]]:
    existing = {
        (row.employee_id, row.leave_type_id)
        for row in (
            await session.execute(
                select(HrLeaveBalanceLedger).where(
                    HrLeaveBalanceLedger.entry_type == "ACCRUAL", HrLeaveBalanceLedger.effective_date == ref_date
                )
            )
        )
        .scalars()
        .all()
    }
    assign_branch = {
        a.employee_id: a.branch_id
        for a in (
            await session.execute(
                select(HrEmployeeAssignments).where(
                    HrEmployeeAssignments.is_primary.is_(True),
                    HrEmployeeAssignments.valid_from <= ref_date,
                    (HrEmployeeAssignments.valid_until.is_(None) | (HrEmployeeAssignments.valid_until >= ref_date)),
                )
            )
        )
        .scalars()
        .all()
    }
    employees = list(
        (await session.execute(select(HrEmployees).where(HrEmployees.employee_status.in_(("ACTIVE", "ON_NOTICE")))))
        .scalars()
        .all()
    )
    return existing, assign_branch, employees


async def run_leave_accruals(session: AsyncSession, *, effective_date: date | None = None) -> LeaveAccrualSummary:
    """Credit due MONTHLY/QUARTERLY/YEARLY leave accruals idempotently to hr_leave_balance_ledger."""
    await apply_rls_context(session, bypass_rls=True)
    ref_date = effective_date or datetime.now(UTC).date()
    due_by_company_type = await _load_due_policies(session, ref_date)
    if not due_by_company_type:
        return LeaveAccrualSummary(effective_date=ref_date, entries_created=0)

    existing, assign_branch, employees = await _load_accrual_context(session, ref_date)
    created = 0
    for (company_id, leave_type_id), candidates in due_by_company_type.items():
        for emp in employees:
            if emp.company_id != company_id or (emp.employee_id, leave_type_id) in existing:
                continue
            chosen = _select_employee_policy(emp, assign_branch.get(emp.employee_id), candidates)
            if chosen is None:
                continue
            policy, amount = chosen
            session.add(
                HrLeaveBalanceLedger(
                    employee_id=emp.employee_id,
                    leave_type_id=leave_type_id,
                    entry_type="ACCRUAL",
                    days=amount,
                    effective_date=ref_date,
                    reason=f"Scheduled {policy.accrual_frequency} accrual",
                )
            )
            created += 1
    await session.commit()
    return LeaveAccrualSummary(effective_date=ref_date, entries_created=created)
