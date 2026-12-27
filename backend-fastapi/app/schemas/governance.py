"""Pydantic v2 schemas for Access Governance & Policy Test Harness (HR-SCR-14)."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.pdp.catalogue import ScopeType, SensitivityClass
from app.pdp.engine import PdpChannel, PdpReasonCode, PdpVerdict

RoleMappingUnitType = Literal["HEAD_OFFICE", "BRANCH", "ANY"]
RecertificationFilterDecision = Literal["PENDING", "KEEP", "REVOKE"]


class PolicyTestRequest(BaseModel):
    """Input payload for non-mutating HR-SCR-14 policy simulation (HR-FR-046)."""

    subject_user_id: UUID
    subject_employee_id: UUID | None = None
    company_id: UUID
    roles: list[str] = Field(min_length=1, max_length=20)
    assigned_branch_ids: list[UUID] = Field(default_factory=list)
    department_subtree_ids: list[UUID] = Field(default_factory=list)
    team_ids: list[UUID] = Field(default_factory=list)
    is_active: bool = True
    mfa_verified: bool = False
    explicit_denies: list[str] = Field(default_factory=list)

    action: str = Field(min_length=2, max_length=80)
    resource_type: str = Field(min_length=2, max_length=40)
    resource_id: UUID | None = None
    resource_branch_id: UUID | None = None
    resource_department_id: UUID | None = None
    resource_team_id: UUID | None = None
    owner_employee_id: UUID | None = None
    sensitivity_class: SensitivityClass = "INTERNAL"
    aggregation_level: Literal["individual", "consolidated"] = "individual"
    group_size: int | None = Field(default=None, ge=0)
    domain: str = Field(default="hr", max_length=40)
    channel: PdpChannel = "TEST"
    purpose: str | None = Field(default=None, max_length=1000)


class PolicyTestResponse(BaseModel):
    """Outcome returned by HR-SCR-14 policy test harness."""

    decision_id: UUID
    decision: PdpVerdict
    reason_code: PdpReasonCode
    detail: str
    matched_roles: list[str]
    decided_at: datetime


class SensitivityClassOut(BaseModel):
    """Sensitivity class policy rule."""

    class_code: SensitivityClass
    requires_purpose: bool
    requires_mfa_step_up: bool


class RolePolicySummaryOut(BaseModel):
    """Read-only summary of a declarative role policy."""

    role_code: str
    scope: str
    permissions: list[str]
    allowed_classes: list[SensitivityClass]
    denied_classes: list[SensitivityClass]


class RecertificationDecisionRequest(BaseModel):
    """Decision payload for quarterly privileged access recertification (HR-FR-045)."""

    decision: Literal["KEEP", "REVOKE"]
    reason: str | None = Field(default=None, min_length=1, max_length=1000)

    @model_validator(mode="after")
    def require_reason_on_revoke(self) -> RecertificationDecisionRequest:
        if self.decision == "REVOKE" and not (self.reason and self.reason.strip()):
            raise ValueError("reason is required when revoking access.")
        return self


class RecertificationDecisionResponse(BaseModel):
    """Updated recertification status."""

    recertification_id: UUID
    decision: Literal["KEEP", "REVOKE"]
    decided_at: datetime
    provisioning_request_id: UUID | None = None


class RoleMappingCreate(BaseModel):
    """Propose a designation -> access role mapping; it waits for a second person."""

    designation_id: UUID
    unit_type: RoleMappingUnitType = "ANY"
    shared_role_id: UUID
    scope_code: ScopeType
    allowed_classes: list[SensitivityClass] = Field(min_length=1)
    denied_classes: list[SensitivityClass] = Field(default_factory=list)
    valid_from: datetime | None = None


class AccessRoleOut(BaseModel):
    """An access role a mapping can point to."""

    shared_role_id: UUID
    role_code: str


class RoleMappingOut(BaseModel):
    """Role mapping projection returned by Governance APIs."""

    role_mapping_id: UUID
    designation_id: UUID
    designation_code: str
    unit_type: str
    shared_role_id: UUID
    role_code: str | None
    scope_code: str
    allowed_classes: list[str]
    denied_classes: list[str]
    version_no: int
    mapping_status: str
    proposed_by_user_id: UUID
    approved_by_user_id: UUID | None
    is_approved: bool
    created_by_user_id: UUID | None
    valid_from: datetime | None
    valid_until: datetime | None


class RecertificationCreate(BaseModel):
    """Create a quarterly privileged access recertification review item (HR-FR-045)."""

    campaign_code: str = Field(min_length=2, max_length=30)
    subject_employee_id: UUID
    shared_role_id: UUID
    reviewer_user_id: UUID


class RecertificationOut(BaseModel):
    """Access recertification review record."""

    model_config = ConfigDict(from_attributes=True)

    recertification_id: UUID
    campaign_code: str
    subject_employee_id: UUID
    shared_role_id: UUID
    reviewer_user_id: UUID
    decision: str
    decided_at: datetime | None
    provisioning_request_id: UUID | None
    created_at: datetime


class PolicyDecisionOut(BaseModel):
    """Policy decision log row projected for governance & security audit review."""

    model_config = ConfigDict(from_attributes=True)

    decision_id: UUID
    subject_user_id: UUID
    action: str
    resource_type: str
    resource_id: UUID | None
    resource_branch_id: UUID | None
    sensitivity_class: str | None
    channel: str
    decision: str
    reason_code: str
    purpose: str | None
    decided_at: datetime
    correlation_id: str


class RestrictedAccessLogOut(BaseModel):
    """Restricted access log record capturing purpose-logged reads of sensitive records."""

    model_config = ConfigDict(from_attributes=True)

    access_log_id: UUID
    decision_id: UUID
    user_id: UUID
    employee_id: UUID
    record_type: str
    record_id: UUID
    purpose: str
    accessed_at: datetime


class AiPdpEvaluateRequest(BaseModel):
    """Server-side AI channel PDP check forwarded by DB-less ai_assistant."""

    actions: list[str] = Field(min_length=1, max_length=10)
    resource_type: str = Field(min_length=2, max_length=60)
    sensitivity_class: SensitivityClass = "INTERNAL"
    resource_id: UUID | None = None
    branch_id: UUID | None = None
    owner_employee_id: UUID | None = None
    aggregation_level: Literal["individual", "consolidated"] = "individual"
    domain: str = "hr"
    high_impact: bool = False
    purpose: str | None = Field(default=None, max_length=500)


class AiPdpEvaluateOut(BaseModel):
    """Outcome of channel='AI' PDP evaluation persisted to hr_policy_decisions."""

    decision_id: str
    decision: Literal["ALLOW", "DENY"]
    reason_code: str
    allowed: bool
    message: str
    guidance: str | None = None


class AiInteractionRecordRequest(BaseModel):
    """Immutable redacted AI interaction payload submitted by DB-less ai_assistant."""

    session_ref: str = Field(default="ui-hr-scr-15", min_length=1, max_length=80)
    prompt_summary: str = Field(min_length=1, max_length=2000)
    resolved_action: str = Field(min_length=2, max_length=80)
    resolved_resources: dict[str, Any] = Field(default_factory=dict)
    decision: Literal["ALLOW", "DENY", "PARTIAL"]
    reason_code: str = Field(min_length=2, max_length=60)
    decision_id: str | None = None
    response_summary: str = Field(default="", max_length=4000)
