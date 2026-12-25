"""Pydantic v2 schemas for Module H11 – HR Reporting & Audited Exports."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

MetricCode = Literal[
    "HEADCOUNT",
    "JOINERS",
    "LEAVERS",
    "ATTRITION",
    "VACANCIES",
    "ATTENDANCE_EXCEPTIONS",
    "LEAVE_UTILISATION",
    "OVERTIME",
    "PAYROLL_COST",
    "EXPENSE_TOTAL",
]
AllowedDimension = Literal["company", "branch", "department", "designation", "employment_type"]
ExportFormat = Literal["CSV", "XLSX"]

MAX_REPORTING_RANGE_DAYS = 366


def _default_company_dimensions() -> list[AllowedDimension]:
    return ["company"]


def _default_branch_dimensions() -> list[AllowedDimension]:
    return ["branch"]


class ReportingQueryRequest(BaseModel):
    metric_code: MetricCode
    from_date: date
    to_date: date
    dimensions: list[AllowedDimension] = Field(default_factory=_default_company_dimensions)
    branch_id: UUID | None = None
    department_id: UUID | None = None
    consolidated: bool = True

    @model_validator(mode="after")
    def validate_date_window(self) -> ReportingQueryRequest:
        if self.to_date < self.from_date:
            raise ValueError("to_date must be on or after from_date.")
        if (self.to_date - self.from_date).days > MAX_REPORTING_RANGE_DAYS:
            raise ValueError(f"Reporting date range cannot exceed {MAX_REPORTING_RANGE_DAYS} days.")
        return self


class ReportingSliceOut(BaseModel):
    projection_id: UUID
    metric_code: str
    period_date: date
    company_id: UUID
    branch_id: UUID | None
    department_id: UUID | None
    designation_id: UUID | None
    group_size: int
    metric_value: Decimal


class ReportingResponse(BaseModel):
    metric_code: str
    suppressed_slice_count: int
    items: list[ReportingSliceOut]


class ExportJobCreate(BaseModel):
    report_code: MetricCode
    export_format: ExportFormat = "CSV"
    from_date: date
    to_date: date
    dimensions: list[AllowedDimension] = Field(default_factory=_default_branch_dimensions)
    purpose: str = Field(min_length=3, max_length=1000)
    is_unmasked: bool = False

    @model_validator(mode="after")
    def validate_export_window(self) -> ExportJobCreate:
        if self.to_date < self.from_date:
            raise ValueError("to_date must be on or after from_date.")
        if (self.to_date - self.from_date).days > MAX_REPORTING_RANGE_DAYS:
            raise ValueError(f"Export date range cannot exceed {MAX_REPORTING_RANGE_DAYS} days.")
        return self


class ExportJobOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    export_job_id: UUID
    requested_by_user_id: UUID
    report_code: str
    filters_json: dict | list
    purpose: str
    is_unmasked: bool
    result_document_id: UUID | None
    expires_at: datetime | None
    job_status: str


class ProjectionRefreshRequest(BaseModel):
    """Materialise reporting projections over an operational period (<= 366 days)."""

    from_date: date
    to_date: date
    as_of_date: date | None = None

    @model_validator(mode="after")
    def validate_refresh_window(self) -> ProjectionRefreshRequest:
        if self.to_date < self.from_date:
            raise ValueError("to_date must be on or after from_date.")
        if (self.to_date - self.from_date).days > MAX_REPORTING_RANGE_DAYS:
            raise ValueError(f"Projection window cannot exceed {MAX_REPORTING_RANGE_DAYS} days.")
        return self


class ProjectionRefreshOut(BaseModel):
    period_date: date
    rows_written: int
    metrics_refreshed: list[str]


class ExecutiveSummaryRequest(BaseModel):
    from_date: date
    to_date: date
    branch_id: UUID | None = None
    department_id: UUID | None = None

    @model_validator(mode="after")
    def validate_summary_window(self) -> ExecutiveSummaryRequest:
        if self.to_date < self.from_date:
            raise ValueError("to_date must be on or after from_date.")
        if (self.to_date - self.from_date).days > MAX_REPORTING_RANGE_DAYS:
            raise ValueError(f"Executive summary range cannot exceed {MAX_REPORTING_RANGE_DAYS} days.")
        return self


class ExecutiveMetricSummaryOut(BaseModel):
    metric_code: str
    total_group_size: int
    total_value: Decimal | None
    suppressed: bool = False


class ExecutiveSummaryResponse(BaseModel):
    from_date: date
    to_date: date
    branch_id: UUID | None = None
    department_id: UUID | None = None
    suppressed_metric_count: int
    metrics: list[ExecutiveMetricSummaryOut]
