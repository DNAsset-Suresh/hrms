"""Module H9 – Performance (6 tables) — SQLAlchemy 2.0 models (BTP HRMS DB 1.3)."""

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


class HrKpis(Base, AuditColumnsMixin):
    """Purpose: KPI definitions."""

    __tablename__ = "hr_kpis"

    kpi_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    kpi_code: Mapped[str] = mapped_column(
        String(40), nullable=False, comment="Code",
    )
    kpi_name: Mapped[str] = mapped_column(
        String(160), nullable=False, comment="Name",
    )
    unit: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="PERCENT, COUNT, AMOUNT, DAYS",
    )
    owner_branch_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_branches.branch_id"), nullable=True, comment="Branch",
    )
    owner_department_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_departments.department_id"), nullable=True, comment="Department",
    )
    target_value: Mapped[Decimal] = mapped_column(
        Numeric(18, 4), nullable=False, comment="Target",
    )
    valid_from: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Start",
    )
    valid_until: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="End",
    )

class HrKpiResults(Base, AuditColumnsMixin):
    """Purpose: KPI results."""

    __tablename__ = "hr_kpi_results"

    kpi_result_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    kpi_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_kpis.kpi_id"), nullable=False, comment="KPI",
    )
    period_start: Mapped[date] = mapped_column(
        Date, nullable=False, comment="From",
    )
    period_end: Mapped[date] = mapped_column(
        Date, nullable=False, comment="To",
    )
    actual_value: Mapped[Decimal] = mapped_column(
        Numeric(18, 4), nullable=False, comment="Actual",
    )
    source: Mapped[str] = mapped_column(
        String(30), nullable=False, comment="MANUAL, SALES_PLATFORM, CRMS",
    )

class HrSopPublications(Base, AuditColumnsMixin):
    """Purpose: SOPs published to audiences."""

    __tablename__ = "hr_sop_publications"

    sop_publication_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    document_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="SOP document",
    )
    title: Mapped[str] = mapped_column(
        String(200), nullable=False, comment="Title",
    )
    audience_json: Mapped[dict | list] = mapped_column(
        JSONB, nullable=False, comment="Branch/department/designation scope",
    )
    acknowledge_by: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="Due",
    )
    published_by_user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Publisher",
    )

class HrSopAcknowledgements(Base):
    """Purpose: Acknowledgements."""

    __tablename__ = "hr_sop_acknowledgements"

    acknowledgement_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    sop_publication_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_sop_publications.sop_publication_id"), nullable=False, comment="SOP",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    acknowledged_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, comment="Time",
    )

class HrGoals(Base, AuditColumnsMixin):
    """Purpose: Employee goals."""

    __tablename__ = "hr_goals"

    goal_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    review_cycle_code: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="Cycle",
    )
    goal_text: Mapped[str] = mapped_column(
        Text, nullable=False, comment="Goal",
    )
    weight_pct: Mapped[Decimal] = mapped_column(
        Numeric(5, 2), nullable=False, comment="Weight",
    )
    kpi_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_kpis.kpi_id"), nullable=True, comment="Linked KPI",
    )

class HrReviews(Base, AuditColumnsMixin):
    """Purpose: Performance reviews."""

    __tablename__ = "hr_reviews"

    review_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    review_cycle_code: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="Cycle",
    )
    reviewer_employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Reviewer",
    )
    reviewer_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="SELF, SOLID_MANAGER, DOTTED_MANAGER, HR",
    )
    rating: Mapped[int | None] = mapped_column(
        SmallInteger, nullable=True, comment="1–5",
    )
    comments: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="Comments",
    )
    review_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="DRAFT, SUBMITTED, CALIBRATED, SHARED",
    )
