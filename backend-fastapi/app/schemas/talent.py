"""Pydantic v2 schemas for Module H3 – Talent, Onboarding, Joiner Activation & Probation."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, EmailStr, Field, model_validator

RequisitionReason = Literal["NEW", "REPLACEMENT", "EXPANSION"]
RequisitionStatus = Literal["DRAFT", "PENDING_APPROVAL", "OPEN", "ON_HOLD", "FILLED", "CANCELLED"]
ApprovalDecision = Literal["APPROVED", "REJECTED"]
CandidateSource = Literal["REFERRAL", "JOB_PORTAL", "CAREERS_PAGE", "AGENCY", "CAMPUS"]
ApplicationStage = Literal["APPLIED", "SCREENING", "INTERVIEW", "OFFER", "HIRED", "REJECTED", "WITHDRAWN"]
InterviewRec = Literal["HIRE", "NO_HIRE", "HOLD"]
OfferStatus = Literal["DRAFT", "PENDING_APPROVAL", "SENT", "ACCEPTED", "DECLINED", "WITHDRAWN"]
ChecklistType = Literal["ONBOARDING", "OFFBOARDING"]
ChecklistItemStatus = Literal["OPEN", "DONE", "NOT_APPLICABLE"]
ProbationAction = Literal["CONFIRMATION", "PROBATION_EXTENSION", "SEPARATION"]


class RequisitionCreate(BaseModel):
    requisition_reference: str = Field(min_length=3, max_length=30)
    position_id: UUID | None = None
    proposed_designation_id: UUID | None = None
    branch_id: UUID
    department_id: UUID | None = None
    headcount: int = Field(default=1, ge=1, le=50)
    reason: RequisitionReason
    hiring_manager_employee_id: UUID

    @model_validator(mode="after")
    def check_position_or_designation(self) -> RequisitionCreate:
        if self.position_id is None and self.proposed_designation_id is None:
            raise ValueError("Specify either position_id or proposed_designation_id.")
        return self


class RequisitionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    requisition_id: UUID
    requisition_reference: str
    position_id: UUID | None
    proposed_designation_id: UUID | None
    branch_id: UUID
    department_id: UUID | None
    headcount: int
    reason: str
    hiring_manager_employee_id: UUID
    requisition_status: str


class ApprovalDecideRequest(BaseModel):
    decision: ApprovalDecision
    reason: str | None = Field(default=None, max_length=1000)

    @model_validator(mode="after")
    def require_reason_on_reject(self) -> ApprovalDecideRequest:
        if self.decision == "REJECTED" and not (self.reason and self.reason.strip()):
            raise ValueError("reason is required when rejecting an approval step.")
        return self


class ApprovalOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    approval_id: UUID
    subject_type: str
    subject_id: UUID
    step_no: int
    approver_role_code: str
    approver_user_id: UUID | None
    decision: str
    reason: str | None
    decided_at: datetime | None


class CandidateCreate(BaseModel):
    full_name: str = Field(min_length=2, max_length=160)
    email: EmailStr | None = None
    mobile: str | None = Field(default=None, max_length=30)
    resume_document_id: UUID | None = None
    source: CandidateSource = "CAREERS_PAGE"
    consent_to_retain_until: date | None = None


class CandidateOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    candidate_id: UUID
    full_name: str
    email: str | None
    mobile: str | None
    resume_document_id: UUID | None
    source: str
    consent_to_retain_until: date | None


class ApplicationCreate(BaseModel):
    requisition_id: UUID
    candidate_id: UUID


class ApplicationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    application_id: UUID
    requisition_id: UUID
    candidate_id: UUID
    application_stage: str


class InterviewCreate(BaseModel):
    application_id: UUID
    round_no: int = Field(ge=1, le=10)
    scheduled_at: datetime
    panel_user_ids: list[UUID] = Field(min_length=1)
    feedback: str | None = Field(default=None, max_length=4000)
    rating: int | None = Field(default=None, ge=1, le=5)
    recommendation: InterviewRec | None = None


class InterviewOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    interview_id: UUID
    application_id: UUID
    round_no: int
    scheduled_at: datetime
    panel_user_ids: list[Any] | dict[str, Any]
    feedback: str | None
    rating: int | None
    recommendation: str | None


class OfferCreate(BaseModel):
    application_id: UUID
    designation_id: UUID
    grade_id: UUID | None = None
    annual_ctc: Decimal = Field(gt=0)
    currency_code: str = Field(default="INR", min_length=3, max_length=3)
    proposed_joining_date: date
    offer_document_id: UUID | None = None


class OfferAcceptRequest(BaseModel):
    employee_number: str = Field(min_length=2, max_length=30)
    user_id: UUID | None = None
    employment_type: Literal["PERMANENT", "CONTRACT", "INTERN", "CONSULTANT", "FRANCHISE_STAFF"] = "PERMANENT"
    probation_months: int = Field(default=6, ge=0, le=36)


class OfferOut(BaseModel):
    offer_id: UUID
    application_id: UUID
    designation_id: UUID
    grade_id: UUID | None
    annual_ctc: Decimal | None = None
    currency_code: str
    proposed_joining_date: date
    offer_document_id: UUID | None
    offer_status: str


class ChecklistItemDef(BaseModel):
    item_code: str = Field(min_length=2, max_length=60)
    owner_role: str = Field(min_length=2, max_length=40)
    requires_evidence: bool = False
    due_offset_days: int = 0


class ChecklistTemplateCreate(BaseModel):
    checklist_type: ChecklistType = "ONBOARDING"
    designation_id: UUID | None = None
    branch_id: UUID | None = None
    items: list[ChecklistItemDef] = Field(min_length=1)


class ChecklistTemplateOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    template_id: UUID
    checklist_type: str
    designation_id: UUID | None
    branch_id: UUID | None
    items_json: list[Any] | dict[str, Any]


class ChecklistItemCompleteRequest(BaseModel):
    item_status: ChecklistItemStatus = "DONE"
    evidence_document_id: UUID | None = None


class ChecklistItemOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    item_id: UUID
    checklist_id: UUID
    item_code: str
    owner_user_id: UUID | None
    due_date: date | None
    item_status: str
    evidence_document_id: UUID | None
    completed_at: datetime | None


class ChecklistOut(BaseModel):
    checklist_id: UUID
    employee_id: UUID
    checklist_type: str
    checklist_status: str
    items: list[ChecklistItemOut] = Field(default_factory=list)


class JoinerActivateRequest(BaseModel):
    user_id: UUID
    shared_roles_to_request: list[str] = Field(min_length=1)
    privileged_role_requested: bool = False


class AccessProvisioningOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    provisioning_request_id: UUID
    employee_id: UUID
    request_type: str
    roles_to_add: dict[str, Any] | list[Any] | None
    request_status: str
    requested_at: datetime


class ProbationAlertOut(BaseModel):
    employee_id: UUID
    employee_number: str
    probation_end_date: date
    window_stage: Literal["T_30", "T_7", "OVERDUE_ESCALATE"]


class ProbationDecisionRequest(BaseModel):
    action: ProbationAction
    effective_date: date
    new_probation_end_date: date | None = None
    reason: str = Field(min_length=1, max_length=1000)

    @model_validator(mode="after")
    def validate_extension_date(self) -> ProbationDecisionRequest:
        if self.action == "PROBATION_EXTENSION" and self.new_probation_end_date is None:
            raise ValueError("new_probation_end_date is required for PROBATION_EXTENSION.")
        return self
