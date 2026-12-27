"""Submodule B5.1 — Shifts, holiday calendars, attendance periods & geo helpers (Module H5)."""

from __future__ import annotations

import math
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h1_org import HrDepartments, HrTeams
from app.models.h2_employees import HrEmployees
from app.models.h5_attendance import (
    HrAttendancePeriods,
    HrHolidayCalendars,
    HrHolidays,
    HrShiftAssignments,
    HrShifts,
)
from app.pdp.rls import apply_caller_rls_context
from app.schemas.time import (
    AttendancePeriodCreate,
    DevicePunchRow,
    HolidayCalendarCreate,
    HolidayCreate,
    ShiftAssignmentCreate,
    ShiftCreate,
)
from app.services.organisation.shared_offices import load_branch_in_company
from app.services.outbox import enqueue_outbox_event

EARTH_RADIUS_METERS = 6371000
MAX_PUNCH_DURATION = timedelta(hours=24)
DUPLICATE_PUNCH_MERGE_SECONDS = 120


def haversine_distance_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> int:
    """Compute great-circle distance in metres."""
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


# @nist ac-3 "Retain punch geolocation only when field-role consent is enabled"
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
        key = (row.employee_number.strip().upper(), row.punched_at.date())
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


async def find_open_period(
    session: AsyncSession, company_id: UUID, work_date: date
) -> HrAttendancePeriods:
    """Resolve attendance period covering work_date for the caller's company."""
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
    """Create a shift definition inside caller's company."""
    if payload.company_id != caller.company_id:
        raise ForbiddenError("Cannot create shifts in another company.")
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


async def _validate_shift_assignment_refs(
    session: AsyncSession, company_id: UUID, payload: ShiftAssignmentCreate
) -> None:
    if (await session.execute(select(HrShifts.shift_id).where(HrShifts.shift_id == payload.shift_id, HrShifts.company_id == company_id))).scalar_one_or_none() is None:
        raise NotFoundError("Shift")
    if payload.branch_id is not None:
        await load_branch_in_company(session, payload.branch_id, company_id)
    if payload.team_id is not None:
        team = (
            await session.execute(
                select(HrTeams.team_id).join(HrDepartments, HrDepartments.department_id == HrTeams.department_id).where(HrTeams.team_id == payload.team_id, HrDepartments.company_id == company_id)
            )
        ).scalar_one_or_none()
        if team is None:
            raise NotFoundError("Team")
    if payload.employee_id is not None:
        emp = (await session.execute(select(HrEmployees.employee_id).where(HrEmployees.employee_id == payload.employee_id, HrEmployees.company_id == company_id))).scalar_one_or_none()
        if emp is None:
            raise NotFoundError("Employee")


async def create_shift_assignment(
    session: AsyncSession, caller: CallerIdentity, payload: ShiftAssignmentCreate
) -> HrShiftAssignments:
    """Assign a company-owned shift to a company branch, team, or employee."""
    await apply_caller_rls_context(session, caller)
    await _validate_shift_assignment_refs(session, caller.company_id, payload)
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
    """Create a company holiday calendar."""
    if payload.company_id != caller.company_id:
        raise ForbiddenError("Cannot create holiday calendars in another company.")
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
    session: AsyncSession,
    holiday_calendar_id: UUID,
    payload: HolidayCreate,
    *,
    company_id: UUID | None = None,
) -> HrHolidays:
    """Add a holiday entry to a calendar verified within optional company scope."""
    cal_stmt = select(HrHolidayCalendars.holiday_calendar_id).where(
        HrHolidayCalendars.holiday_calendar_id == holiday_calendar_id
    )
    if company_id is not None:
        cal_stmt = cal_stmt.where(HrHolidayCalendars.company_id == company_id)
    if (await session.execute(cal_stmt)).scalar_one_or_none() is None:
        raise NotFoundError("Holiday calendar")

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
    """Create a non-overlapping attendance tracking period in caller's company."""
    if payload.company_id != caller.company_id:
        raise ForbiddenError("Cannot create attendance periods in another company.")
    overlap = (
        await session.execute(
            select(HrAttendancePeriods.attendance_period_id).where(
                HrAttendancePeriods.company_id == payload.company_id,
                HrAttendancePeriods.period_start <= payload.period_end,
                HrAttendancePeriods.period_end >= payload.period_start,
            )
        )
    ).scalar_one_or_none()
    if overlap is not None:
        raise ConflictError("Attendance period overlaps an existing period in this company.")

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
    """Lock a company attendance period with FOR UPDATE and emit AttendanceLocked."""
    period = (
        await session.execute(
            select(HrAttendancePeriods)
            .where(
                HrAttendancePeriods.attendance_period_id == attendance_period_id,
                HrAttendancePeriods.company_id == caller.company_id,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if period is None:
        raise NotFoundError("Attendance period")
    if period.locked_at is not None:
        raise ConflictError("Attendance period is already locked.")

    now = datetime.now(UTC)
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
