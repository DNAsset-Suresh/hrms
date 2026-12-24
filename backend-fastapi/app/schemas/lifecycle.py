"""Pydantic v2 schemas for Module H4 — Lifecycle Movers & Offboarding."""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

MoverEventType = Literal[
    "TRANSFER",
    "PROMOTION",
    "DESIGNATION_CHANGE",
    "GRADE_CHANGE",
    "MANAGER_CHANGE",
    "CONFIRMATION",
    "PROBATION_EXTENSION",
]

SeparationType = Literal[
    "RESIGNATION",
    "TERMINATION",
    "RETIREMENT",
    "END_OF_CONTRACT",
    "DEATH",
]


class LifecycleToValues(BaseModel):
    """Structured target attributes for an effective-dated lifecycle event."""

    branch_id: UUID | None = None
    department_id: UUID | None = None
    team_id: UUID | None = None
    designation_id: UUID | None = None
    position_id: UUID | None = None
    grade_id: UUID | None = None
    manager_employee_id: UUID | None = None
    roles_to_add: list[str] = Field(default_factory=list, max_length=20)
    roles_to_remove: list[str] = Field(default_factory=list, max_length=20)


class LifecycleEventCreate(BaseModel):
    """Request to create an effective-dated mover/confirmation lifecycle event (HR-SCR-08)."""

    employee_id: UUID
    event_type: MoverEventType
    effective_date: date
    to_values: LifecycleToValues
    reason: str = Field(min_length=3, max_length=1000)
    hr_override: bool = False


class LifecycleApprovalRequest(BaseModel):
    """Approval step decision for a pending lifecycle event."""

    decision: Literal["APPROVED", "REJECTED"]
    reason: str = Field(min_length=3, max_length=500)


class LifecycleEventOut(BaseModel):
    """Response representation of a lifecycle event."""

    model_config = ConfigDict(from_attributes=True)

    lifecycle_event_id: UUID
    employee_id: UUID
    event_type: str
    effective_date: date
    from_values: dict | list | None = None
    to_values: dict | list
    reason: str | None = None
    event_status: str
    applied_at: datetime | None = None
    arrears_required: bool = False
    provisioning_request_id: UUID | None = None


class SeparationInitiateRequest(BaseModel):
    """Initiate employee separation & offboarding clearance checklist (HR-SCR-08 / HR-SCR-07)."""

    employee_id: UUID
    separation_type: SeparationType
    notice_date: date
    last_working_day: date
    exit_time: datetime | None = None
    exit_interview_notes: str | None = Field(default=None, max_length=4000)
    reason: str = Field(min_length=3, max_length=1000)

    @model_validator(mode="after")
    def _validate_dates(self) -> SeparationInitiateRequest:
        if self.separation_type != "DEATH" and self.last_working_day < self.notice_date:
            raise ValueError("last_working_day cannot precede notice_date.")
        return self


class LeaverExecuteRequest(BaseModel):
    """Execute separation exit, role revocation (<= 1h SLA), and CRMS return event."""

    exit_time: datetime | None = None
    require_clearance_complete: bool = True
    hr_override_reason: str | None = Field(default=None, max_length=500)


class FnfStatusUpdateRequest(BaseModel):
    """Advance full-and-final settlement status on a separation record."""

    fnf_status: Literal["CALCULATED", "PAID"]


class SeparationOut(BaseModel):
    """Response representation of a separation and leaver revocation status."""

    model_config = ConfigDict(from_attributes=True)

    separation_id: UUID
    employee_id: UUID
    lifecycle_event_id: UUID
    separation_type: str
    notice_date: date
    last_working_day: date
    exit_time: datetime | None = None
    exit_interview_notes: str | None = None
    fnf_status: str
    separation_status: str
    checklist_id: UUID | None = None
    provisioning_request_id: UUID | None = None
    leaver_sla_within_1h: bool | None = None
