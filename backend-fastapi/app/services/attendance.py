"""Domain services for Module H5 – Time: Attendance, Shifts, Exceptions & Locks."""

from __future__ import annotations

import math
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h5_attendance import (
    HrAttendanceExceptions,
    HrAttendanceImports,
    HrAttendancePeriods,
    HrAttendanceRecords,
    HrAttendanceRegularisations,
    HrHolidayCalendars,
    HrHolidays,
    HrShiftAssignments,
    HrShifts,
)
from app.pdp.engine import ResourceContext, evaluate_policy, record_policy_decision
from app.schemas.time import (
    AttendancePeriodCreate,
    AttendancePunchRequest,
    DevicePunchImportRequest,
    DevicePunchRow,
    ExceptionCreateRequest,
    ExceptionReviewRequest,
    HolidayCalendarCreate,
    HolidayCreate,
    RegularisationCreate,
    RegularisationDecide,
    ShiftAssignmentCreate,
    ShiftCreate,
)
from app.services.outbox import enqueue_outbox_event

EARTH_RADIUS_METERS = 6371000
MAX_PUNCH_DURATION = timedelta(hours=24)
DUPLICATE_PUNCH_MERGE_SECONDS = 120


def haversine_distance_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> int:
    """Compute great-circle distance in metres (ported from backend/src/services/geofence.ts)."""
    if not (-90 <= lat1 <= 90 and -180 <= lon1 <= 180 and -90 <= lat2 <= 90 and -180 <= lon2 <= 180):
        raise ValidationAppError("Invalid geographic coordinates.")
    d_lat = math.radians(lat2 - lat1)
    d_lon = math.radians(lon2 - lon1)
    a = (
        math.sin(d_lat / 2) ** 2
        + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(d_lon / 2) ** 2
    )
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    return round(EARTH_RADIUS_METERS * c)


def strip_unconsented_geotag(
    *,
    latitude: Decimal | None,
    longitude: Decimal | None,
    geo_consent_enabled: bool,
) -> tuple[Decimal | None, Decimal | None]:
    """Retain coordinates only when field-role geo-tag consent is enabled (HR-FR-023)."""
    if not geo_consent_enabled:
        return None, None
    return latitude, longitude


def resolve_effective_shift(
    assignments: list[HrShiftAssignments],
    *,
    work_date: date,
    employee_id: UUID,
    team_id: UUID | None,
    branch_id: UUID,
) -> UUID | None:
    """Resolve active shift assignment with precedence employee > team > branch (HR-FR-022)."""
    active = [
        a
        for a in assignments
        if a.valid_from <= work_date and (a.valid_until is None or a.valid_until >= work_date)
    ]
    for a in active:
        if a.employee_id == employee_id:
            return a.shift_id
    if team_id is not None:
        for a in active:
            if a.employee_id is None and a.team_id == team_id:
                return a.shift_id
    for a in active:
        if a.employee_id is None and a.team_id is None and a.branch_id == branch_id:
            return a.shift_id
    return None


def merge_duplicate_punches(
    rows: list[DevicePunchRow], *, merge_window_seconds: int = DUPLICATE_PUNCH_MERGE_SECONDS
) -> dict[tuple[str, date], tuple[datetime, datetime | None]]:
    """Group device punches by (employee_number, date), collapsing duplicate bursts."""
    grouped: dict[tuple[str, date], list[datetime]] = {}
    for row in rows:
        code = row.employee_number.strip().upper()
        key = (code, row.punched_at.date())
        grouped.setdefault(key, []).append(row.punched_at)

    merged: dict[tuple[str, date], tuple[datetime, datetime | None]] = {}
    for key, timestamps in grouped.items():
        ordered = sorted(timestamps)
        deduped: list[datetime] = [ordered[0]]
        for ts in ordered[1:]:
            if (ts - deduped[-1]).total_seconds() >= merge_window_seconds:
                deduped.append(ts)
        first_in = deduped[0]
        last_out = deduped[-1] if len(deduped) > 1 and (deduped[-1] - first_in) <= MAX_PUNCH_DURATION else None
        merged[key] = (first_in, last_out)
    return merged


async def _find_open_period(
    session: AsyncSession, company_id: UUID, work_date: date
) -> HrAttendancePeriods:
    period = (
        await session.execute(
            select(HrAttendancePeriods).where(
                HrAttendancePeriods.company_id == company_id,
                HrAttendancePeriods.period_start <= work_date,
                HrAttendancePeriods.period_end >= work_date,
            )
        )
    ).scalar_one_or_none()
    if period is None:
        raise NotFoundError("Attendance period covering work_date")
    return period


async def create_shift(session: AsyncSession, caller: CallerIdentity, payload: ShiftCreate) -> HrShifts:
    shift = HrShifts(
        company_id=payload.company_id,
        shift_code=payload.shift_code.upper(),
        start_time=payload.start_time,
        end_time=payload.end_time,
        grace_minutes=payload.grace_minutes,
        break_minutes=payload.break_minutes,
        week_offs=payload.week_offs,
        created_by_user_id=caller.user_id,
    )
    session.add(shift)
    await session.commit()
    await session.refresh(shift)
    return shift


async def create_shift_assignment(
    session: AsyncSession, caller: CallerIdentity, payload: ShiftAssignmentCreate
) -> HrShiftAssignments:
    assignment = HrShiftAssignments(
        shift_id=payload.shift_id,
        branch_id=payload.branch_id,
        team_id=payload.team_id,
        employee_id=payload.employee_id,
        valid_from=payload.valid_from,
        valid_until=payload.valid_until,
        created_by_user_id=caller.user_id,
    )
    session.add(assignment)
    await session.commit()
    await session.refresh(assignment)
    return assignment


async def create_holiday_calendar(
    session: AsyncSession, caller: CallerIdentity, payload: HolidayCalendarCreate
) -> HrHolidayCalendars:
    cal = HrHolidayCalendars(
        company_id=payload.company_id,
        calendar_name=payload.calendar_name,
        calendar_year=payload.calendar_year,
        created_by_user_id=caller.user_id,
    )
    session.add(cal)
    await session.commit()
    await session.refresh(cal)
    return cal


async def add_holiday(
    session: AsyncSession, holiday_calendar_id: UUID, payload: HolidayCreate
) -> HrHolidays:
    holiday = HrHolidays(
        holiday_calendar_id=holiday_calendar_id,
        holiday_date=payload.holiday_date,
        holiday_name=payload.holiday_name,
        is_optional=payload.is_optional,
    )
    session.add(holiday)
    await session.commit()
    await session.refresh(holiday)
    return holiday


async def create_attendance_period(
    session: AsyncSession, caller: CallerIdentity, payload: AttendancePeriodCreate
) -> HrAttendancePeriods:
    period = HrAttendancePeriods(
        company_id=payload.company_id,
        period_start=payload.period_start,
        period_end=payload.period_end,
        created_by_user_id=caller.user_id,
    )
    session.add(period)
    await session.commit()
    await session.refresh(period)
    return period


async def lock_attendance_period(
    session: AsyncSession, caller: CallerIdentity, attendance_period_id: UUID
) -> HrAttendancePeriods:
    period = (
        await session.execute(
            select(HrAttendancePeriods).where(
                HrAttendancePeriods.attendance_period_id == attendance_period_id
            )
        )
    ).scalar_one_or_none()
    if period is None:
        raise NotFoundError("Attendance period")
    if period.locked_at is not None:
        raise ConflictError("Attendance period is already locked.")

    now = datetime.now(timezone.utc)
    period.locked_at = now
    period.locked_by_user_id = caller.user_id
    enqueue_outbox_event(
        session,
        aggregate_type="ATTENDANCE_PERIOD",
        aggregate_id=period.attendance_period_id,
        event_type="AttendanceLocked",
        payload={
            "attendance_period_id": period.attendance_period_id,
            "company_id": period.company_id,
            "period_start": period.period_start.isoformat(),
            "period_end": period.period_end.isoformat(),
            "locked_at": now.isoformat(),
        },
    )
    await session.commit()
    await session.refresh(period)
    return period


async def record_punch(
    session: AsyncSession, caller: CallerIdentity, payload: AttendancePunchRequest
) -> HrAttendanceRecords:
    if caller.employee_id is None:
        raise ForbiddenError("Employee profile required to punch attendance.")

    period = await _find_open_period(session, caller.company_id, payload.work_date)
    if period.locked_at is not None:
        raise ConflictError("Attendance period is locked; submit an HR-approved regularisation.")

    now = datetime.now(timezone.utc)
    lat, lng = strip_unconsented_geotag(
        latitude=payload.latitude,
        longitude=payload.longitude,
        geo_consent_enabled=payload.geo_consent_enabled,
    )

    rec = (
        await session.execute(
            select(HrAttendanceRecords).where(
                HrAttendanceRecords.employee_id == caller.employee_id,
                HrAttendanceRecords.work_date == payload.work_date,
            )
        )
    ).scalar_one_or_none()

    if payload.punch_kind == "IN":
        if rec is None:
            rec = HrAttendanceRecords(
                employee_id=caller.employee_id,
                work_date=payload.work_date,
                check_in_at=now,
                source=payload.source,
                check_in_lat=lat,
                check_in_lng=lng,
                day_status="PRESENT",
                attendance_period_id=period.attendance_period_id,
                created_by_user_id=caller.user_id,
            )
            session.add(rec)
        elif rec.check_in_at is None:
            rec.check_in_at = now
            rec.check_in_lat = lat
            rec.check_in_lng = lng
    else:
        if rec is None or rec.check_in_at is None:
            raise ValidationAppError("Cannot check out before checking in.")
        if now <= rec.check_in_at:
            raise ValidationAppError("check_out_at must be after check_in_at.")
        if (now - rec.check_in_at) > MAX_PUNCH_DURATION:
            raise ValidationAppError("Attendance punch duration cannot exceed 24 hours.")
        rec.check_out_at = now

    await session.commit()
    await session.refresh(rec)
    return rec


async def import_device_punches(
    session: AsyncSession, caller: CallerIdentity, payload: DevicePunchImportRequest
) -> HrAttendanceImports:
    merged = merge_duplicate_punches(payload.rows)
    employees = (
        await session.execute(select(HrEmployees).where(HrEmployees.company_id == caller.company_id))
    ).scalars().all()
    emp_by_code = {e.employee_number.upper(): e for e in employees}

    matched_count = 0
    for (emp_code, work_date), (in_at, out_at) in merged.items():
        emp = emp_by_code.get(emp_code)
        if emp is None:
            continue
        period = await _find_open_period(session, caller.company_id, work_date)
        if period.locked_at is not None:
            continue
        matched_count += 1
        existing = (
            await session.execute(
                select(HrAttendanceRecords).where(
                    HrAttendanceRecords.employee_id == emp.employee_id,
                    HrAttendanceRecords.work_date == work_date,
                )
            )
        ).scalar_one_or_none()
        if existing is None:
            session.add(
                HrAttendanceRecords(
                    employee_id=emp.employee_id,
                    work_date=work_date,
                    check_in_at=in_at,
                    check_out_at=out_at,
                    source="DEVICE",
                    day_status="PRESENT",
                    attendance_period_id=period.attendance_period_id,
                    created_by_user_id=caller.user_id,
                )
            )
        else:
            existing.check_in_at = existing.check_in_at or in_at
            if out_at and (existing.check_out_at is None or out_at > existing.check_out_at):
                existing.check_out_at = out_at

    imp = HrAttendanceImports(
        branch_id=payload.branch_id,
        document_id=payload.document_id,
        row_count=len(payload.rows),
        matched_count=matched_count,
        import_status="PROCESSED",
        created_by_user_id=caller.user_id,
    )
    session.add(imp)
    await session.commit()
    await session.refresh(imp)
    return imp


async def create_attendance_exception(
    session: AsyncSession, caller: CallerIdentity, payload: ExceptionCreateRequest
) -> HrAttendanceExceptions:
    rec = (
        await session.execute(
            select(HrAttendanceRecords).where(
                HrAttendanceRecords.attendance_record_id == payload.attendance_record_id
            )
        )
    ).scalar_one_or_none()
    if rec is None:
        raise NotFoundError("Attendance record")

    assignment = (
        await session.execute(
            select(HrEmployeeAssignments).where(
                HrEmployeeAssignments.employee_id == rec.employee_id,
                HrEmployeeAssignments.is_primary.is_(True),
                HrEmployeeAssignments.valid_until.is_(None),
            )
        )
    ).scalar_one_or_none()
    if assignment is None:
        raise NotFoundError("Employee branch assignment")

    exc = HrAttendanceExceptions(
        attendance_record_id=rec.attendance_record_id,
        exception_type=payload.exception_type,
        branch_id=assignment.branch_id,
        department_id=assignment.department_id,
        review_status="OPEN",
        created_by_user_id=caller.user_id,
    )
    session.add(exc)
    await session.commit()
    await session.refresh(exc)
    return exc


async def review_attendance_exception(
    session: AsyncSession,
    caller: CallerIdentity,
    exception_id: UUID,
    payload: ExceptionReviewRequest,
) -> HrAttendanceExceptions:
    exc = (
        await session.execute(
            select(HrAttendanceExceptions).where(HrAttendanceExceptions.exception_id == exception_id)
        )
    ).scalar_one_or_none()
    if exc is None:
        raise NotFoundError("Attendance exception")

    res = ResourceContext(
        resource_type="ATTENDANCE_EXCEPTION",
        company_id=caller.company_id,
        sensitivity_class="INTERNAL",
        resource_id=exc.exception_id,
        branch_id=exc.branch_id,
        department_id=exc.department_id,
    )
    action = "attendance.manage" if "HR_ADMIN" in caller.roles else "attendance.exception.review"
    verdict = evaluate_policy(caller, res, action, channel="API")
    await record_policy_decision(
        session, caller=caller, resource=res, action=action, channel="API", purpose=None, result=verdict
    )
    if verdict.decision != "ALLOW":
        await session.commit()
        raise ForbiddenError(verdict.detail, code=verdict.reason_code)

    exc.review_status = payload.review_status
    exc.reviewed_by_user_id = caller.user_id
    exc.review_note = payload.review_note
    await session.commit()
    await session.refresh(exc)
    return exc


async def submit_regularisation(
    session: AsyncSession, caller: CallerIdentity, payload: RegularisationCreate
) -> HrAttendanceRegularisations:
    rec = (
        await session.execute(
            select(HrAttendanceRecords).where(
                HrAttendanceRecords.attendance_record_id == payload.attendance_record_id
            )
        )
    ).scalar_one_or_none()
    if rec is None:
        raise NotFoundError("Attendance record")
    if caller.employee_id != rec.employee_id and "HR_ADMIN" not in caller.roles:
        raise ForbiddenError("You can only regularise your own attendance records.")

    reg = HrAttendanceRegularisations(
        attendance_record_id=rec.attendance_record_id,
        requested_in_at=payload.requested_in_at,
        requested_out_at=payload.requested_out_at,
        reason=payload.reason,
        request_status="PENDING",
        created_by_user_id=caller.user_id,
    )
    session.add(reg)
    await session.commit()
    await session.refresh(reg)
    return reg


async def decide_regularisation(
    session: AsyncSession,
    caller: CallerIdentity,
    regularisation_id: UUID,
    payload: RegularisationDecide,
) -> HrAttendanceRegularisations:
    reg = (
        await session.execute(
            select(HrAttendanceRegularisations).where(
                HrAttendanceRegularisations.regularisation_id == regularisation_id
            )
        )
    ).scalar_one_or_none()
    if reg is None:
        raise NotFoundError("Attendance regularisation")
    if reg.request_status != "PENDING":
        raise ConflictError("Regularisation has already been decided.")

    rec = (
        await session.execute(
            select(HrAttendanceRecords).where(
                HrAttendanceRecords.attendance_record_id == reg.attendance_record_id
            )
        )
    ).scalar_one()
    period = (
        await session.execute(
            select(HrAttendancePeriods).where(
                HrAttendancePeriods.attendance_period_id == rec.attendance_period_id
            )
        )
    ).scalar_one()
    if period.locked_at is not None and "HR_ADMIN" not in caller.roles:
        raise ForbiddenError("Locked attendance period corrections require HR Admin approval.")

    reg.request_status = payload.decision
    reg.decided_by_user_id = caller.user_id

    if payload.decision == "APPROVED":
        if reg.requested_in_at is not None:
            rec.check_in_at = reg.requested_in_at
        if reg.requested_out_at is not None:
            rec.check_out_at = reg.requested_out_at
        rec.source = "REGULARISED"
        rec.day_status = "PRESENT"

    await session.commit()
    await session.refresh(reg)
    return reg
