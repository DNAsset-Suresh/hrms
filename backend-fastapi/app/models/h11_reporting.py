"""Module H11 – Reporting (2 tables) — SQLAlchemy 2.0 models (BTP HRMS DB 1.3)."""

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


class HrReportingProjection(Base):
    """Purpose: Aggregated HR metrics."""

    __tablename__ = "hr_reporting_projection"

    projection_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    metric_code: Mapped[str] = mapped_column(
        String(60), nullable=False, comment="Metric",
    )
    period_date: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Date",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    branch_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_branches.branch_id"), nullable=True, comment="Branch",
    )
    department_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_departments.department_id"), nullable=True, comment="Department",
    )
    designation_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_designations.designation_id"), nullable=True, comment="Designation",
    )
    group_size: Mapped[int] = mapped_column(
        Integer, nullable=False, comment="Underlying count",
    )
    metric_value: Mapped[Decimal] = mapped_column(
        Numeric(18, 4), nullable=False, comment="Value",
    )
    refreshed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, comment="Refreshed",
    )

class HrExportJobs(Base, AuditColumnsMixin):
    """Purpose: Audited exports."""

    __tablename__ = "hr_export_jobs"

    export_job_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    requested_by_user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Requester",
    )
    report_code: Mapped[str] = mapped_column(
        String(60), nullable=False, comment="Report",
    )
    filters_json: Mapped[dict | list] = mapped_column(
        JSONB, nullable=False, comment="Filters",
    )
    purpose: Mapped[str] = mapped_column(
        Text, nullable=False, comment="Purpose",
    )
    is_unmasked: Mapped[bool] = mapped_column(
        Boolean, nullable=False, comment="Unmasked",
    )
    result_document_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="File",
    )
    expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Expiry",
    )
    job_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="QUEUED, RUNNING, DONE, FAILED, EXPIRED",
    )
