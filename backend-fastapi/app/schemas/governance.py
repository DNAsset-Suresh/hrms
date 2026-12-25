"""Pydantic v2 schemas for Access Governance & Policy Test Harness (HR-SCR-14)."""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, model_validator

from app.pdp.catalogue import SensitivityClass
from app.pdp.engine import PdpChannel, PdpReasonCode, PdpVerdict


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
