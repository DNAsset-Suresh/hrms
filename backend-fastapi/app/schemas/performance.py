"""Pydantic v2 schemas for Module H9 — KPIs, SOP Publications, Goals & Reviews."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

KpiUnit = Literal["PERCENT", "COUNT", "AMOUNT", "DAYS"]
KpiSource = Literal["MANUAL", "SALES_PLATFORM", "CRMS"]
ReviewStatus = Literal["DRAFT", "SUBMITTED", "CALIBRATED", "SHARED"]


class KpiCreate(BaseModel):
    kpi_code: str = Field(min_length=2, max_length=40)
    kpi_name: str = Field(min_length=2, max_length=160)
    unit: KpiUnit
    owner_branch_id: UUID | None = None
    owner_department_id: UUID | None = None
    target_value: Decimal = Field(max_digits=18, decimal_places=4)
    valid_from: date
    valid_until: date | None = None

    @model_validator(mode="after")
    def _validate_dates(self) -> KpiCreate:
        if self.valid_until is not None and self.valid_until < self.valid_from:
            raise ValueError("valid_until cannot precede valid_from.")
        return self


class KpiOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    kpi_id: UUID
    company_id: UUID
    kpi_code: str
    kpi_name: str
    unit: str
    owner_branch_id: UUID | None = None
    owner_department_id: UUID | None = None
    target_value: Decimal
    valid_from: date
    valid_until: date | None = None


class KpiResultCreate(BaseModel):
    kpi_id: UUID
    period_start: date
    period_end: date
    actual_value: Decimal = Field(max_digits=18, decimal_places=4)
    source: KpiSource = "MANUAL"

    @model_validator(mode="after")
    def _validate_dates(self) -> KpiResultCreate:
        if self.period_end < self.period_start:
            raise ValueError("period_end cannot precede period_start.")
        return self


class KpiResultOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    kpi_result_id: UUID
    kpi_id: UUID
    period_start: date
    period_end: date
    actual_value: Decimal
    source: str


class SopAudience(BaseModel):
    branch_ids: list[UUID] = Field(default_factory=list)
    department_ids: list[UUID] = Field(default_factory=list)
    designation_codes: list[str] = Field(default_factory=list)


class SopPublicationCreate(BaseModel):
    document_id: UUID
    title: str = Field(min_length=3, max_length=200)
    audience: SopAudience
    acknowledge_by: date | None = None


class SopPublicationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    sop_publication_id: UUID
    document_id: UUID
    title: str
    audience_json: dict | list
    acknowledge_by: date | None = None
    published_by_user_id: UUID


class SopAcknowledgeOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    acknowledgement_id: UUID
    sop_publication_id: UUID
    employee_id: UUID
    acknowledged_at: datetime


class GoalItemInput(BaseModel):
    goal_text: str = Field(min_length=3, max_length=2000)
    weight_pct: Decimal = Field(gt=Decimal("0.00"), le=Decimal("100.00"), max_digits=5, decimal_places=2)
    kpi_id: UUID | None = None


class GoalSetRequest(BaseModel):
    employee_id: UUID
    review_cycle_code: str = Field(min_length=2, max_length=20)
    goals: list[GoalItemInput] = Field(min_length=1, max_length=20)


class GoalOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    goal_id: UUID
    employee_id: UUID
    review_cycle_code: str
    goal_text: str
    weight_pct: Decimal
    kpi_id: UUID | None = None


class ReviewCycleInitRequest(BaseModel):
    employee_id: UUID
    review_cycle_code: str = Field(min_length=2, max_length=20)
    hr_reviewer_employee_id: UUID | None = None


class ReviewSubmitRequest(BaseModel):
    rating: int | None = Field(default=None, ge=1, le=5)
    comments: str | None = Field(default=None, max_length=4000)
    review_status: ReviewStatus = "SUBMITTED"


class ReviewOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    review_id: UUID
    employee_id: UUID
    review_cycle_code: str
    reviewer_employee_id: UUID
    reviewer_type: str
    rating: int | None = None
    comments: str | None = None
    review_status: str
