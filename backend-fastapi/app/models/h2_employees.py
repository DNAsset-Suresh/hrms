"""Module H2 – Employees (7 tables) — SQLAlchemy 2.0 models (BTP HRMS DB 1.3)."""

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


class HrEmployees(Base, AuditColumnsMixin):
    """Purpose: Employee master."""

    __tablename__ = "hr_employees"

    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="Employee",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    employee_number: Mapped[str] = mapped_column(
        String(30), nullable=False, comment="Employee number",
    )
    user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="Shared user (required once active)",
    )
    first_name: Mapped[str] = mapped_column(
        String(100), nullable=False, comment="First name",
    )
    last_name: Mapped[str | None] = mapped_column(
        String(100), nullable=True, comment="Last name",
    )
    preferred_name: Mapped[str | None] = mapped_column(
        String(100), nullable=True, comment="Preferred name",
    )
    date_of_birth_encrypted: Mapped[bytes | None] = mapped_column(
        LargeBinary, nullable=True, comment="Encrypted DOB",
    )
    gender: Mapped[str | None] = mapped_column(
        String(20), nullable=True, comment="Self-declared",
    )
    work_email: Mapped[str | None] = mapped_column(
        String(254), nullable=True, comment="Work email",
    )
    employment_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="PERMANENT, CONTRACT, INTERN, CONSULTANT",
    )
    joining_date: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Joining",
    )
    probation_end_date: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="Probation end",
    )
    confirmation_date: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="Confirmed",
    )
    employee_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="PRE_JOINING, ACTIVE, ON_NOTICE, SEPARATED",
    )
    separation_date: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="Exit date",
    )
    sensitivity_class: Mapped[str] = mapped_column(
        String(30), nullable=False, comment="CONFIDENTIAL",
    )

class HrEmployeeAssignments(Base, AuditColumnsMixin):
    """Purpose: Effective-dated placement (supersedes consolidated user_office_assignments for staff)."""

    __tablename__ = "hr_employee_assignments"

    assignment_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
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
    designation_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_designations.designation_id"), nullable=False, comment="Designation",
    )
    position_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_positions.position_id"), nullable=True, comment="Position",
    )
    grade_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_grades.grade_id"), nullable=True, comment="Grade",
    )
    is_primary: Mapped[bool] = mapped_column(
        Boolean, nullable=False, comment="Primary assignment",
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

class HrEmployeeContacts(Base, AuditColumnsMixin):
    """Purpose: Emergency and personal contacts."""

    __tablename__ = "hr_employee_contacts"

    employee_contact_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    contact_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="EMERGENCY, PERSONAL_EMAIL, PERSONAL_MOBILE, ADDRESS",
    )
    name: Mapped[str | None] = mapped_column(
        String(160), nullable=True, comment="Contact name",
    )
    relationship: Mapped[str | None] = mapped_column(
        String(60), nullable=True, comment="Relationship",
    )
    value_encrypted: Mapped[bytes] = mapped_column(
        LargeBinary, nullable=False, comment="Encrypted value",
    )
    address_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="Shared address",
    )

class HrEmployeeStatutoryIds(Base, AuditColumnsMixin):
    """Purpose: Encrypted statutory identifiers."""

    __tablename__ = "hr_employee_statutory_ids"

    statutory_id_row: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    id_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="PAN, AADHAAR_REF, UAN, ESI, PASSPORT",
    )
    value_encrypted: Mapped[bytes] = mapped_column(
        LargeBinary, nullable=False, comment="Encrypted value",
    )
    value_hash: Mapped[str] = mapped_column(
        CHAR(64), nullable=False, comment="Hash for duplicate check",
    )
    masked_value: Mapped[str] = mapped_column(
        String(30), nullable=False, comment="Mask",
    )
    verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Verified",
    )
    sensitivity_class: Mapped[str] = mapped_column(
        String(30), nullable=False, comment="RESTRICTED_PAYROLL",
    )

class HrEmployeeBankAccounts(Base, AuditColumnsMixin):
    """Purpose: Tokenised salary bank details."""

    __tablename__ = "hr_employee_bank_accounts"

    bank_account_row: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    account_token: Mapped[str] = mapped_column(
        String(120), nullable=False, comment="Token from vault",
    )
    account_last4: Mapped[str] = mapped_column(
        CHAR(4), nullable=False, comment="Last 4 digits",
    )
    ifsc_code: Mapped[str] = mapped_column(
        String(11), nullable=False, comment="IFSC",
    )
    is_primary: Mapped[bool] = mapped_column(
        Boolean, nullable=False, comment="Primary",
    )
    valid_from: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Start",
    )
    valid_until: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="End",
    )
    verified_by_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="Verifier",
    )

class HrEmployeeDocuments(Base, AuditColumnsMixin):
    """Purpose: HR documents with sensitivity class."""

    __tablename__ = "hr_employee_documents"

    employee_document_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    document_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Shared document",
    )
    document_type: Mapped[str] = mapped_column(
        String(40), nullable=False, comment="OFFER_LETTER, APPOINTMENT_LETTER, ID_PROOF, EDUCATION, EXPERIENCE, POLICY_ACK, MEDICAL, LEGAL, OTHER",
    )
    sensitivity_class: Mapped[str] = mapped_column(
        String(30), nullable=False, comment="Class",
    )
    retention_until: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="Retention",
    )
    verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Verified",
    )

class HrEmployeeChangeRequests(Base, AuditColumnsMixin):
    """Purpose: Self-service sensitive change requests."""

    __tablename__ = "hr_employee_change_requests"

    change_request_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    change_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="BANK, NAME, STATUTORY_ID, DOB",
    )
    proposed_values_encrypted: Mapped[bytes] = mapped_column(
        LargeBinary, nullable=False, comment="Encrypted proposed values",
    )
    evidence_document_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="Evidence",
    )
    request_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="PENDING, APPROVED, REJECTED",
    )
    decided_by_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="HR decider",
    )
    decision_reason: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="Reason",
    )
