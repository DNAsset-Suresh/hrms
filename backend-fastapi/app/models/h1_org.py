"""Module H1 – Organisation structure (11 tables) — SQLAlchemy 2.0 models (BTP HRMS DB 1.3)."""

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


class HrCompanies(Base, AuditColumnsMixin):
    """Purpose: Legal employing companies."""

    __tablename__ = "hr_companies"

    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="Company",
    )
    organisation_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), unique=True, nullable=False, comment="Shared organisation",
    )
    company_code: Mapped[str] = mapped_column(
        String(20), unique=True, nullable=False, comment="Code",
    )
    legal_name: Mapped[str] = mapped_column(
        String(200), nullable=False, comment="Legal name",
    )
    payroll_currency: Mapped[str] = mapped_column(
        CHAR(3), nullable=False, comment="Currency",
    )
    company_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="ACTIVE, INACTIVE",
    )

class HrBranches(Base, AuditColumnsMixin):
    """Purpose: Head Office and branch offices."""

    __tablename__ = "hr_branches"

    branch_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="Branch",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    office_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), unique=True, nullable=False, comment="Shared office",
    )
    branch_code: Mapped[str] = mapped_column(
        String(20), unique=True, nullable=False, comment="Code",
    )
    branch_name: Mapped[str] = mapped_column(
        String(160), nullable=False, comment="Name",
    )
    is_head_office: Mapped[bool] = mapped_column(
        Boolean, nullable=False, comment="Head Office flag",
    )
    reporting_pattern: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="HEAD_OFFICE, LARGE_BRANCH, SMALL_BRANCH",
    )
    holiday_calendar_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_holiday_calendars.holiday_calendar_id", deferrable=True, initially="DEFERRED"), nullable=True, comment="Calendar",
    )
    branch_manager_position_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_positions.position_id", deferrable=True, initially="DEFERRED"), nullable=True, comment="Branch Manager position",
    )
    opened_on: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="Opened",
    )
    closed_on: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="Closed",
    )
    branch_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="PLANNED, ACTIVE, CLOSED",
    )

class HrDepartments(Base, AuditColumnsMixin):
    """Purpose: Reusable department tree."""

    __tablename__ = "hr_departments"

    department_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="Department",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    branch_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_branches.branch_id"), nullable=False, comment="Owning branch (Head Office or branch)",
    )
    parent_department_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_departments.department_id"), nullable=True, comment="Parent",
    )
    department_code: Mapped[str] = mapped_column(
        String(30), nullable=False, comment="Code",
    )
    department_name: Mapped[str] = mapped_column(
        String(160), nullable=False, comment="Name",
    )
    head_position_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_positions.position_id", deferrable=True, initially="DEFERRED"), nullable=True, comment="Department Head position",
    )
    valid_from: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Start",
    )
    valid_until: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="End",
    )

class HrTeams(Base, AuditColumnsMixin):
    """Purpose: Teams within departments."""

    __tablename__ = "hr_teams"

    team_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="Team",
    )
    department_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_departments.department_id"), nullable=False, comment="Department",
    )
    team_name: Mapped[str] = mapped_column(
        String(120), nullable=False, comment="Name",
    )
    lead_position_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_positions.position_id", deferrable=True, initially="DEFERRED"), nullable=True, comment="Team Lead position",
    )
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, comment="Active",
    )

class HrDesignations(Base, AuditColumnsMixin):
    """Purpose: Job titles (organisational designation, not access)."""

    __tablename__ = "hr_designations"

    designation_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="Designation",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    designation_code: Mapped[str] = mapped_column(
        String(40), nullable=False, comment="Code",
    )
    title: Mapped[str] = mapped_column(
        String(120), nullable=False, comment="Title",
    )
    title_ta: Mapped[str | None] = mapped_column(
        String(120), nullable=True, comment="Tamil title",
    )
    role_category: Mapped[str] = mapped_column(
        String(30), nullable=False, comment="GOVERNANCE, EXECUTIVE, CORPORATE_ADMIN, DEPARTMENT_HIERARCHY, BRANCH_LEADERSHIP, BRANCH_FUNCTIONAL, BRANCH_WORKFORCE",
    )
    default_grade_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_grades.grade_id"), nullable=True, comment="Default grade",
    )
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, comment="Active",
    )

class HrGrades(Base, AuditColumnsMixin):
    """Purpose: Grades and pay bands."""

    __tablename__ = "hr_grades"

    grade_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="Grade",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    grade_code: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="Code",
    )
    band_min: Mapped[Decimal | None] = mapped_column(
        Numeric(18, 2), nullable=True, comment="Band minimum (RESTRICTED_PAYROLL)",
    )
    band_max: Mapped[Decimal | None] = mapped_column(
        Numeric(18, 2), nullable=True, comment="Band maximum (RESTRICTED_PAYROLL)",
    )
    currency_code: Mapped[str] = mapped_column(
        CHAR(3), nullable=False, comment="Currency",
    )

class HrPositions(Base, AuditColumnsMixin):
    """Purpose: Budgeted seats."""

    __tablename__ = "hr_positions"

    position_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="Position",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    position_code: Mapped[str] = mapped_column(
        String(30), unique=True, nullable=False, comment="Code",
    )
    designation_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_designations.designation_id"), nullable=False, comment="Designation",
    )
    branch_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_branches.branch_id"), nullable=False, comment="Branch",
    )
    department_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_departments.department_id"), nullable=True, comment="Department",
    )
    team_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_teams.team_id"), nullable=True, comment="Team",
    )
    grade_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_grades.grade_id"), nullable=True, comment="Grade",
    )
    reports_to_position_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_positions.position_id"), nullable=True, comment="Reports-to position",
    )
    position_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="VACANT, FILLED, FROZEN, CLOSED",
    )
    valid_from: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Start",
    )
    valid_until: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="End",
    )

class HrReportingLines(Base, AuditColumnsMixin):
    """Purpose: Solid and dotted reporting lines."""

    __tablename__ = "hr_reporting_lines"

    reporting_line_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    manager_employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Manager",
    )
    line_type: Mapped[str] = mapped_column(
        String(10), nullable=False, comment="SOLID or DOTTED",
    )
    purpose_code: Mapped[str | None] = mapped_column(
        String(30), nullable=True, comment="FINANCE_POLICY, LEGAL_POLICY, INSPECTION_STANDARDS, OTHER (required for DOTTED)",
    )
    valid_from: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Start",
    )
    valid_until: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="End",
    )
    lifecycle_event_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_lifecycle_events.lifecycle_event_id", deferrable=True, initially="DEFERRED"), nullable=True, comment="Source event",
    )

class HrBoardMembers(Base, AuditColumnsMixin):
    """Purpose: Board composition."""

    __tablename__ = "hr_board_members"

    board_member_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Shared user",
    )
    employee_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=True, comment="Employee if also employed",
    )
    board_role: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="CHAIRPERSON, DIRECTOR, INDEPENDENT_DIRECTOR",
    )
    committees: Mapped[dict | list | None] = mapped_column(
        JSONB, nullable=True, comment="Committee codes",
    )
    term_start: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Start",
    )
    term_end: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="End",
    )

class HrBoardMeetings(Base, AuditColumnsMixin):
    """Purpose: Board meetings."""

    __tablename__ = "hr_board_meetings"

    board_meeting_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    meeting_date: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Date",
    )
    meeting_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="BOARD, COMMITTEE, AGM, EGM",
    )
    minutes_document_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="Minutes (BOARD class)",
    )
    meeting_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="SCHEDULED, HELD, MINUTES_APPROVED",
    )

class HrBoardDocuments(Base, AuditColumnsMixin):
    """Purpose: Board papers and approved reports."""

    __tablename__ = "hr_board_documents"

    board_document_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    board_meeting_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_board_meetings.board_meeting_id"), nullable=True, comment="Meeting",
    )
    document_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Document",
    )
    title: Mapped[str] = mapped_column(
        String(200), nullable=False, comment="Title",
    )
    sensitivity_class: Mapped[str] = mapped_column(
        String(30), nullable=False, comment="Fixed BOARD",
    )
    published_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Published",
    )
