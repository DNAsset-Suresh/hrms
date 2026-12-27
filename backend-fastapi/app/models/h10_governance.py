"""Module H10 – Access governance and AI (7 tables) — SQLAlchemy 2.0 models (BTP HRMS DB 1.3)."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    SmallInteger,
    String,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import AuditColumnsMixin, Base, new_uuid


class HrSensitivityClasses(Base):
    """Purpose: Record sensitivity classes."""

    __tablename__ = "hr_sensitivity_classes"

    class_code: Mapped[str] = mapped_column(
        String(30), primary_key=True, nullable=False, comment="Class",
    )
    description: Mapped[str] = mapped_column(
        Text, nullable=False, comment="Meaning",
    )
    requires_purpose: Mapped[bool] = mapped_column(
        Boolean, nullable=False, comment="Purpose required",
    )
    requires_mfa_step_up: Mapped[bool] = mapped_column(
        Boolean, nullable=False, comment="Step-up",
    )
    retention_years: Mapped[int | None] = mapped_column(
        SmallInteger, nullable=True, comment="Default retention",
    )

class HrAccessScopes(Base):
    """Purpose: Scope templates used in mappings."""

    __tablename__ = "hr_access_scopes"

    scope_code: Mapped[str] = mapped_column(
        String(30), primary_key=True, nullable=False, comment="Scope",
    )
    description: Mapped[str] = mapped_column(
        Text, nullable=False, comment="Meaning",
    )
    attribute_rule: Mapped[dict | list] = mapped_column(
        JSONB, nullable=False, comment="Machine-readable rule",
    )

class HrRoleMappings(Base, AuditColumnsMixin):
    """Purpose: Designation/unit to access role mapping."""

    __tablename__ = "hr_role_mappings"

    role_mapping_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    designation_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_designations.designation_id"), nullable=False, comment="Designation",
    )
    unit_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="HEAD_OFFICE, BRANCH, ANY",
    )
    shared_role_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Shared roles",
    )
    role_code: Mapped[str | None] = mapped_column(
        String(40), nullable=True, comment="Name of the shared role, read when proposed",
    )
    scope_code: Mapped[str] = mapped_column(
        String(30), ForeignKey("hr_access_scopes.scope_code"), nullable=False, comment="Scope",
    )
    allowed_classes: Mapped[dict | list] = mapped_column(
        JSONB, nullable=False, comment="Sensitivity classes allowed",
    )
    denied_classes: Mapped[dict | list | None] = mapped_column(
        JSONB, nullable=True, comment="Explicit denies",
    )
    version_no: Mapped[int] = mapped_column(
        Integer, nullable=False, comment="Version",
    )
    mapping_status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="PENDING", comment="PENDING, APPROVED, REJECTED, CLOSED",
    )
    proposed_by_user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Who proposed it",
    )
    approved_by_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="Approver",
    )
    valid_from: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Start",
    )
    valid_until: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="End",
    )

class HrAccessRecertifications(Base, AuditColumnsMixin):
    """Purpose: Periodic access reviews."""

    __tablename__ = "hr_access_recertifications"

    recertification_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    campaign_code: Mapped[str] = mapped_column(
        String(30), nullable=False, comment="Campaign",
    )
    subject_employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Subject",
    )
    shared_role_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Role",
    )
    reviewer_user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Reviewer (≠ subject)",
    )
    decision: Mapped[str] = mapped_column(
        String(10), nullable=False, comment="PENDING, KEEP, REVOKE",
    )
    decided_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Time",
    )
    provisioning_request_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_access_provisioning_requests.provisioning_request_id"), nullable=True, comment="Revocation request",
    )

class HrPolicyDecisions(Base):
    """Purpose: Policy decision log (restricted classes, denials, tests, AI)."""

    __tablename__ = "hr_policy_decisions"
    __table_args__ = ({"postgresql_partition_by": "RANGE (decided_at)"},)

    decision_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    subject_user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Subject",
    )
    action: Mapped[str] = mapped_column(
        String(80), nullable=False, comment="Permission",
    )
    resource_type: Mapped[str] = mapped_column(
        String(40), nullable=False, comment="Resource type",
    )
    resource_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="Resource",
    )
    resource_branch_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_branches.branch_id"), nullable=True, comment="Resource branch",
    )
    sensitivity_class: Mapped[str | None] = mapped_column(
        String(30), nullable=True, comment="Class",
    )
    channel: Mapped[str] = mapped_column(
        String(10), nullable=False, comment="UI, API, AI, TEST",
    )
    decision: Mapped[str] = mapped_column(
        String(10), nullable=False, comment="ALLOW or DENY",
    )
    reason_code: Mapped[str] = mapped_column(
        String(40), nullable=False, comment="MISSING_PERMISSION, OUT_OF_SCOPE, RESTRICTED_CLASS, EXPLICIT_DENY, HIGH_IMPACT_ACTION, ALLOWED",
    )
    purpose: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="Stated purpose",
    )
    decided_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), primary_key=True, nullable=False, comment="Time",
    )
    correlation_id: Mapped[str] = mapped_column(
        String(80), nullable=False, comment="Correlation",
    )

class HrRestrictedAccessLog(Base):
    """Purpose: Every read of a RESTRICTED record."""

    __tablename__ = "hr_restricted_access_log"

    access_log_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    decision_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Decision",
    )
    user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Reader",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Record owner",
    )
    record_type: Mapped[str] = mapped_column(
        String(40), nullable=False, comment="Type",
    )
    record_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Record",
    )
    purpose: Mapped[str] = mapped_column(
        Text, nullable=False, comment="Purpose",
    )
    accessed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, comment="Time",
    )

class HrAiInteractions(Base):
    """Purpose: HRMS AI assistant interactions."""

    __tablename__ = "hr_ai_interactions"

    interaction_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="User",
    )
    session_ref: Mapped[str] = mapped_column(
        String(80), nullable=False, comment="Conversation",
    )
    prompt_redacted: Mapped[str] = mapped_column(
        Text, nullable=False, comment="Prompt with sensitive values redacted",
    )
    resolved_action: Mapped[str | None] = mapped_column(
        String(80), nullable=True, comment="Resolved permission",
    )
    resolved_resources: Mapped[dict | list | None] = mapped_column(
        JSONB, nullable=True, comment="Resource references",
    )
    decision: Mapped[str] = mapped_column(
        String(10), nullable=False, comment="ALLOW, DENY, PARTIAL",
    )
    reason_code: Mapped[str] = mapped_column(
        String(40), nullable=False, comment="Reason",
    )
    decision_ids: Mapped[dict | list | None] = mapped_column(
        JSONB, nullable=True, comment="hr_policy_decisions references",
    )
    response_summary: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="Redacted summary",
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()"), comment="Time",
    )
