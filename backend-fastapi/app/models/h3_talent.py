"""Module H3 – Talent and onboarding (9 tables) — SQLAlchemy 2.0 models (BTP HRMS DB 1.3)."""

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


class HrRequisitions(Base, AuditColumnsMixin):
    """Purpose: Hiring requests."""

    __tablename__ = "hr_requisitions"

    requisition_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    requisition_reference: Mapped[str] = mapped_column(
        String(30), unique=True, nullable=False, comment="Reference",
    )
    position_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_positions.position_id"), nullable=True, comment="Existing position",
    )
    proposed_designation_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_designations.designation_id"), nullable=True, comment="For new position",
    )
    branch_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_branches.branch_id"), nullable=False, comment="Branch",
    )
    department_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_departments.department_id"), nullable=True, comment="Department",
    )
    headcount: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, comment="1–50",
    )
    reason: Mapped[str] = mapped_column(
        String(30), nullable=False, comment="NEW, REPLACEMENT, EXPANSION",
    )
    hiring_manager_employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Hiring manager",
    )
    requisition_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="DRAFT, PENDING_APPROVAL, OPEN, ON_HOLD, FILLED, CANCELLED",
    )

class HrApprovals(Base, AuditColumnsMixin):
    """Purpose: Generic approval steps for HR workflows (typed by subject)."""

    __tablename__ = "hr_approvals"

    approval_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    subject_type: Mapped[str] = mapped_column(
        String(30), nullable=False, comment="REQUISITION, OFFER, LIFECYCLE_EVENT, LEAVE, EXPENSE, PAYROLL_RUN, ROLE_MAPPING",
    )
    subject_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Subject",
    )
    step_no: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, comment="Step",
    )
    approver_role_code: Mapped[str] = mapped_column(
        String(40), nullable=False, comment="Required role",
    )
    approver_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="Actual approver",
    )
    decision: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="PENDING, APPROVED, REJECTED, RECOMMENDED, NOT_RECOMMENDED",
    )
    reason: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="Reason",
    )
    decided_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Time",
    )

class HrCandidates(Base, AuditColumnsMixin):
    """Purpose: Candidates."""

    __tablename__ = "hr_candidates"

    candidate_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    full_name: Mapped[str] = mapped_column(
        String(160), nullable=False, comment="Name",
    )
    email: Mapped[str | None] = mapped_column(
        String(254), nullable=True, comment="Email",
    )
    mobile: Mapped[str | None] = mapped_column(
        String(30), nullable=True, comment="Mobile",
    )
    resume_document_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="Resume",
    )
    source: Mapped[str] = mapped_column(
        String(30), nullable=False, comment="REFERRAL, JOB_PORTAL, CAREERS_PAGE, AGENCY, CAMPUS",
    )
    consent_to_retain_until: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="Retention consent",
    )

class HrApplications(Base, AuditColumnsMixin):
    """Purpose: Candidate applications to requisitions."""

    __tablename__ = "hr_applications"

    application_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    requisition_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_requisitions.requisition_id"), nullable=False, comment="Requisition",
    )
    candidate_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_candidates.candidate_id"), nullable=False, comment="Candidate",
    )
    application_stage: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="APPLIED, SCREENING, INTERVIEW, OFFER, HIRED, REJECTED, WITHDRAWN",
    )

class HrInterviews(Base, AuditColumnsMixin):
    """Purpose: Interview rounds and feedback."""

    __tablename__ = "hr_interviews"

    interview_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    application_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_applications.application_id"), nullable=False, comment="Application",
    )
    round_no: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, comment="Round",
    )
    scheduled_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, comment="Time",
    )
    panel_user_ids: Mapped[dict | list] = mapped_column(
        JSONB, nullable=False, comment="Panel XREFs",
    )
    feedback: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="Feedback",
    )
    rating: Mapped[int | None] = mapped_column(
        SmallInteger, nullable=True, comment="1–5",
    )
    recommendation: Mapped[str | None] = mapped_column(
        String(20), nullable=True, comment="HIRE, NO_HIRE, HOLD",
    )

class HrOffers(Base, AuditColumnsMixin):
    """Purpose: Offers."""

    __tablename__ = "hr_offers"

    offer_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    application_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_applications.application_id"), nullable=False, comment="Application",
    )
    designation_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_designations.designation_id"), nullable=False, comment="Designation",
    )
    grade_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_grades.grade_id"), nullable=True, comment="Grade",
    )
    annual_ctc: Mapped[Decimal] = mapped_column(
        Numeric(18, 2), nullable=False, comment="Annual CTC (RESTRICTED_PAYROLL)",
    )
    currency_code: Mapped[str] = mapped_column(
        CHAR(3), nullable=False, comment="Currency",
    )
    proposed_joining_date: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Joining",
    )
    offer_document_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="Offer letter",
    )
    offer_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="DRAFT, PENDING_APPROVAL, SENT, ACCEPTED, DECLINED, WITHDRAWN",
    )

class HrChecklistTemplates(Base, AuditColumnsMixin):
    """Purpose: Templates for onboarding and offboarding."""

    __tablename__ = "hr_checklist_templates"

    template_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    checklist_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="ONBOARDING, OFFBOARDING",
    )
    designation_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_designations.designation_id"), nullable=True, comment="Designation filter",
    )
    branch_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_branches.branch_id"), nullable=True, comment="Branch filter",
    )
    items_json: Mapped[dict | list] = mapped_column(
        JSONB, nullable=False, comment="Item definitions with owner role and evidence rule",
    )

class HrChecklists(Base, AuditColumnsMixin):
    """Purpose: Checklist instances."""

    __tablename__ = "hr_checklists"

    checklist_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    template_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_checklist_templates.template_id"), nullable=False, comment="Template",
    )
    checklist_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="ONBOARDING, OFFBOARDING",
    )
    checklist_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="OPEN, COMPLETED, CANCELLED",
    )

class HrChecklistItems(Base, AuditColumnsMixin):
    """Purpose: Checklist items."""

    __tablename__ = "hr_checklist_items"

    item_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    checklist_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_checklists.checklist_id"), nullable=False, comment="Checklist",
    )
    item_code: Mapped[str] = mapped_column(
        String(60), nullable=False, comment="Item",
    )
    owner_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="Owner",
    )
    due_date: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="Due",
    )
    item_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="OPEN, DONE, NOT_APPLICABLE",
    )
    evidence_document_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="Evidence",
    )
    completed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Completed",
    )
