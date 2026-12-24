"""Module H5 – Time: attendance (9 tables) — SQLAlchemy 2.0 models (BTP HRMS DB 1.3)."""

from __future__ import annotations

from datetime import date, datetime, time
from decimal import Decimal
from typing import Any
from uuid import UUID

from geoalchemy2 import Geography
from sqlalchemy import Boolean, CheckConstraint, Date, DateTime, ForeignKey, Index, Integer, LargeBinary, Numeric, SmallInteger, String, Text, Time, text
from sqlalchemy.dialects.postgresql import ARRAY, CHAR, JSONB, UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import AuditColumnsMixin, Base, new_uuid


class HrShifts(Base, AuditColumnsMixin):
    """Purpose: Shift definitions."""

    __tablename__ = "hr_shifts"

    shift_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    shift_code: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="Code",
    )
    start_time: Mapped[time] = mapped_column(
        Time, nullable=False, comment="Start",
    )
    end_time: Mapped[time] = mapped_column(
        Time, nullable=False, comment="End",
    )
    grace_minutes: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, comment="Grace",
    )
    break_minutes: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, comment="Break",
    )
    week_offs: Mapped[dict | list] = mapped_column(
        JSONB, nullable=False, comment="Days",
    )

class HrShiftAssignments(Base, AuditColumnsMixin):
    """Purpose: Shift assignment."""

    __tablename__ = "hr_shift_assignments"

    shift_assignment_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    shift_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_shifts.shift_id"), nullable=False, comment="Shift",
    )
    branch_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_branches.branch_id"), nullable=True, comment="Branch",
    )
    team_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_teams.team_id"), nullable=True, comment="Team",
    )
    employee_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=True, comment="Employee",
    )
    valid_from: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Start",
    )
    valid_until: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="End",
    )

class HrHolidayCalendars(Base, AuditColumnsMixin):
    """Purpose: Holiday calendars."""

    __tablename__ = "hr_holiday_calendars"

    holiday_calendar_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    calendar_name: Mapped[str] = mapped_column(
        String(120), nullable=False, comment="Name",
    )
    calendar_year: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, comment="Year",
    )

class HrHolidays(Base):
    """Purpose: Holiday dates."""

    __tablename__ = "hr_holidays"

    holiday_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    holiday_calendar_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_holiday_calendars.holiday_calendar_id"), nullable=False, comment="Calendar",
    )
    holiday_date: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Date",
    )
    holiday_name: Mapped[str] = mapped_column(
        String(120), nullable=False, comment="Name",
    )
    is_optional: Mapped[bool] = mapped_column(
        Boolean, nullable=False, comment="Restricted holiday",
    )

class HrAttendanceRecords(Base, AuditColumnsMixin):
    """Purpose: Daily attendance."""

    __tablename__ = "hr_attendance_records"

    attendance_record_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    work_date: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Date",
    )
    check_in_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Check-in",
    )
    check_out_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Check-out",
    )
    source: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="WEB, MOBILE, DEVICE, REGULARISED",
    )
    check_in_lat: Mapped[Decimal | None] = mapped_column(
        Numeric(9, 6), nullable=True, comment="Latitude (consented field roles)",
    )
    check_in_lng: Mapped[Decimal | None] = mapped_column(
        Numeric(9, 6), nullable=True, comment="Longitude",
    )
    day_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="PRESENT, ABSENT, HALF_DAY, LEAVE, HOLIDAY, WEEK_OFF",
    )
    attendance_period_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_attendance_periods.attendance_period_id"), nullable=False, comment="Period",
    )

class HrAttendanceImports(Base, AuditColumnsMixin):
    """Purpose: Device/file imports."""

    __tablename__ = "hr_attendance_imports"

    import_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    branch_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_branches.branch_id"), nullable=False, comment="Branch",
    )
    document_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="File",
    )
    row_count: Mapped[int] = mapped_column(
        Integer, nullable=False, comment="Rows",
    )
    matched_count: Mapped[int] = mapped_column(
        Integer, nullable=False, comment="Matched",
    )
    import_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="UPLOADED, PROCESSED, FAILED",
    )

class HrAttendanceExceptions(Base, AuditColumnsMixin):
    """Purpose: Detected exceptions."""

    __tablename__ = "hr_attendance_exceptions"

    exception_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    attendance_record_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_attendance_records.attendance_record_id"), nullable=False, comment="Record",
    )
    exception_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="ABSENT, LATE, EARLY_EXIT, MISSING_PUNCH",
    )
    branch_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_branches.branch_id"), nullable=False, comment="Branch scope",
    )
    department_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_departments.department_id"), nullable=True, comment="Department scope",
    )
    review_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="OPEN, ACCEPTED, REJECTED, AUTO_CLOSED",
    )
    reviewed_by_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="Reviewer",
    )
    review_note: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="Note",
    )

class HrAttendanceRegularisations(Base, AuditColumnsMixin):
    """Purpose: Employee correction requests."""

    __tablename__ = "hr_attendance_regularisations"

    regularisation_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    attendance_record_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_attendance_records.attendance_record_id"), nullable=False, comment="Record",
    )
    requested_in_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Corrected in",
    )
    requested_out_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Corrected out",
    )
    reason: Mapped[str] = mapped_column(
        Text, nullable=False, comment="Reason",
    )
    request_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="PENDING, APPROVED, REJECTED",
    )
    decided_by_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="Decider",
    )

class HrAttendancePeriods(Base, AuditColumnsMixin):
    """Purpose: Attendance periods and locks."""

    __tablename__ = "hr_attendance_periods"

    attendance_period_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    period_start: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Start",
    )
    period_end: Mapped[date] = mapped_column(
        Date, nullable=False, comment="End",
    )
    locked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Locked",
    )
    locked_by_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="Locker",
    )
