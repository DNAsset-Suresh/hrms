"""Module H4 – Lifecycle and offboarding (3 tables) — SQLAlchemy 2.0 models (BTP HRMS DB 1.3)."""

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


class HrLifecycleEvents(Base, AuditColumnsMixin):
    """Purpose: Joiner, mover and leaver events."""

    __tablename__ = "hr_lifecycle_events"

    lifecycle_event_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    event_type: Mapped[str] = mapped_column(
        String(30), nullable=False, comment="JOIN, TRANSFER, PROMOTION, DESIGNATION_CHANGE, GRADE_CHANGE, MANAGER_CHANGE, CONFIRMATION, PROBATION_EXTENSION, SEPARATION",
    )
    effective_date: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Effective",
    )
    from_values: Mapped[dict | list | None] = mapped_column(
        JSONB, nullable=True, comment="Previous values",
    )
    to_values: Mapped[dict | list] = mapped_column(
        JSONB, nullable=False, comment="New values",
    )
    reason: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="Reason",
    )
    event_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="DRAFT, PENDING_APPROVAL, APPROVED, APPLIED, CANCELLED",
    )
    applied_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Applied",
    )

class HrSeparations(Base, AuditColumnsMixin):
    """Purpose: Separation details."""

    __tablename__ = "hr_separations"

    separation_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    lifecycle_event_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_lifecycle_events.lifecycle_event_id"), nullable=False, comment="Event",
    )
    separation_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="RESIGNATION, TERMINATION, RETIREMENT, END_OF_CONTRACT, DEATH",
    )
    notice_date: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Notice",
    )
    last_working_day: Mapped[date] = mapped_column(
        Date, nullable=False, comment="LWD",
    )
    exit_time: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Exact exit time for access revocation",
    )
    exit_interview_notes: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="CONFIDENTIAL",
    )
    fnf_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="PENDING, CALCULATED, PAID",
    )
    separation_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="ON_NOTICE, CLEARED, CLOSED",
    )

class HrAccessProvisioningRequests(Base, AuditColumnsMixin):
    """Purpose: Joiner/mover/leaver access requests sent to the shared platform."""

    __tablename__ = "hr_access_provisioning_requests"

    provisioning_request_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    lifecycle_event_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_lifecycle_events.lifecycle_event_id"), nullable=True, comment="Event",
    )
    request_type: Mapped[str] = mapped_column(
        String(10), nullable=False, comment="JOINER, MOVER, LEAVER",
    )
    roles_to_add: Mapped[dict | list | None] = mapped_column(
        JSONB, nullable=True, comment="Role and scope list",
    )
    roles_to_remove: Mapped[dict | list | None] = mapped_column(
        JSONB, nullable=True, comment="Role and scope list",
    )
    shared_access_request_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="admin_access_requests",
    )
    request_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="QUEUED, SENT, APPROVED, REJECTED, APPLIED, FAILED",
    )
    requested_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, comment="Requested",
    )
    completed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Completed",
    )
