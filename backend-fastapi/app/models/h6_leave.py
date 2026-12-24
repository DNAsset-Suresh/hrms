"""Module H6 – Time: leave (6 tables) — SQLAlchemy 2.0 models (BTP HRMS DB 1.3)."""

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


class HrLeaveTypes(Base, AuditColumnsMixin):
    """Purpose: Leave types."""

    __tablename__ = "hr_leave_types"

    leave_type_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    leave_code: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="Code",
    )
    leave_name: Mapped[str] = mapped_column(
        String(120), nullable=False, comment="Name",
    )
    is_paid: Mapped[bool] = mapped_column(
        Boolean, nullable=False, comment="Paid",
    )
    allows_half_day: Mapped[bool] = mapped_column(
        Boolean, nullable=False, comment="Half-day allowed",
    )
    requires_document_after_days: Mapped[int | None] = mapped_column(
        SmallInteger, nullable=True, comment="Medical document after N days",
    )

class HrLeavePolicies(Base, AuditColumnsMixin):
    """Purpose: Policy by scope."""

    __tablename__ = "hr_leave_policies"

    leave_policy_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    leave_type_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_leave_types.leave_type_id"), nullable=False, comment="Type",
    )
    branch_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_branches.branch_id"), nullable=True, comment="Branch scope",
    )
    employment_type: Mapped[str | None] = mapped_column(
        String(20), nullable=True, comment="Employment type scope",
    )
    annual_entitlement: Mapped[Decimal] = mapped_column(
        Numeric(6, 2), nullable=False, comment="Days per year",
    )
    accrual_frequency: Mapped[str] = mapped_column(
        String(10), nullable=False, comment="MONTHLY, QUARTERLY, YEARLY",
    )
    carry_forward_cap: Mapped[Decimal | None] = mapped_column(
        Numeric(6, 2), nullable=True, comment="Cap",
    )
    encashable: Mapped[bool] = mapped_column(
        Boolean, nullable=False, comment="Encashment",
    )
    min_notice_days: Mapped[int | None] = mapped_column(
        SmallInteger, nullable=True, comment="Notice",
    )
    approval_chain_json: Mapped[dict | list] = mapped_column(
        JSONB, nullable=False, comment="Recommend/approve steps",
    )
    valid_from: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Start",
    )
    valid_until: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="End",
    )

class HrLeaveBalanceLedger(Base, AuditColumnsMixin):
    """Purpose: Append-only leave ledger."""

    __tablename__ = "hr_leave_balance_ledger"

    ledger_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    leave_type_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_leave_types.leave_type_id"), nullable=False, comment="Type",
    )
    entry_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="ACCRUAL, AVAILED, CANCELLED, ADJUSTMENT, ENCASHED, LAPSED, CARRY_FORWARD",
    )
    days: Mapped[Decimal] = mapped_column(
        Numeric(6, 2), nullable=False, comment="Signed days",
    )
    leave_request_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_leave_requests.leave_request_id"), nullable=True, comment="Request",
    )
    effective_date: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Date",
    )
    reason: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="Reason",
    )

class HrLeaveRequests(Base, AuditColumnsMixin):
    """Purpose: Leave requests."""

    __tablename__ = "hr_leave_requests"

    leave_request_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    leave_type_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_leave_types.leave_type_id"), nullable=False, comment="Type",
    )
    from_date: Mapped[date] = mapped_column(
        Date, nullable=False, comment="From",
    )
    to_date: Mapped[date] = mapped_column(
        Date, nullable=False, comment="To",
    )
    half_day_session: Mapped[str | None] = mapped_column(
        String(10), nullable=True, comment="FIRST, SECOND",
    )
    days_requested: Mapped[Decimal] = mapped_column(
        Numeric(6, 2), nullable=False, comment="Days",
    )
    reason: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="Reason",
    )
    is_loss_of_pay: Mapped[bool] = mapped_column(
        Boolean, nullable=False, comment="LOP flag",
    )
    request_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="PENDING, RECOMMENDED, APPROVED, REJECTED, CANCELLED",
    )

class HrLeaveApprovals(Base):
    """Purpose: Recommend and approve steps (subject type LEAVE may also use hr_approvals; this table holds leave-specific detail)."""

    __tablename__ = "hr_leave_approvals"

    leave_approval_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    leave_request_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_leave_requests.leave_request_id"), nullable=False, comment="Request",
    )
    step_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="RECOMMEND or APPROVE",
    )
    actor_user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Actor",
    )
    decision: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="RECOMMENDED, NOT_RECOMMENDED, APPROVED, REJECTED",
    )
    comment: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="Comment",
    )
    decided_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, comment="Time",
    )

class HrLeaveDocuments(Base, AuditColumnsMixin):
    """Purpose: Leave supporting documents."""

    __tablename__ = "hr_leave_documents"

    leave_document_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    leave_request_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_leave_requests.leave_request_id"), nullable=False, comment="Request",
    )
    document_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Document",
    )
    sensitivity_class: Mapped[str] = mapped_column(
        String(30), nullable=False, comment="RESTRICTED_MEDICAL for medical",
    )
    verified_by_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="HR verifier",
    )
    verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Verified",
    )
