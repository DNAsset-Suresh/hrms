"""Pydantic v2 schemas for Modules H5 (Attendance) & H6 (Leave)."""

from __future__ import annotations

from datetime import date, datetime, time
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

PunchSource = Literal["WEB", "MOBILE", "DEVICE", "REGULARISED"]
DayStatus = Literal["PRESENT", "ABSENT", "HALF_DAY", "LEAVE", "HOLIDAY", "WEEK_OFF"]
ExceptionType = Literal["ABSENT", "LATE", "EARLY_EXIT", "MISSING_PUNCH"]
ExceptionReviewStatus = Literal["OPEN", "ACCEPTED", "REJECTED", "AUTO_CLOSED"]
RequestDecision = Literal["APPROVED", "REJECTED"]
RegularisationStatus = Literal["PENDING", "APPROVED", "REJECTED"]
LeaveRequestStatus = Literal["PENDING", "RECOMMENDED", "APPROVED", "REJECTED", "CANCELLED"]
AccrualFrequency = Literal["MONTHLY", "QUARTERLY", "YEARLY"]
HalfDaySession = Literal["FIRST", "SECOND"]
RecommendDecision = Literal["RECOMMENDED", "NOT_RECOMMENDED"]


class ShiftCreate(BaseModel):
    company_id: UUID
    shift_code: str = Field(min_length=2, max_length=20)
    start_time: time
    end_time: time
    grace_minutes: int = Field(default=10, ge=0, le=120)
    break_minutes: int = Field(default=60, ge=0, le=180)
    week_offs: list[str] = Field(default_factory=lambda: ["SUN"])


class ShiftOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    shift_id: UUID
    company_id: UUID
    shift_code: str
    start_time: time
    end_time: time
    grace_minutes: int
    break_minutes: int
    week_offs: list[str] | dict[str, Any]


class ShiftAssignmentCreate(BaseModel):
    shift_id: UUID
    branch_id: UUID | None = None
    team_id: UUID | None = None
    employee_id: UUID | None = None
    valid_from: date
    valid_until: date | None = None

    @model_validator(mode="after")
    def check_target_and_dates(self) -> ShiftAssignmentCreate:
        if not any([self.branch_id, self.team_id, self.employee_id]):
            raise ValueError("Specify at least one of branch_id, team_id, or employee_id.")
        if self.valid_until and self.valid_until < self.valid_from:
            raise ValueError("valid_until must be on or after valid_from.")
        return self


class ShiftAssignmentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    shift_assignment_id: UUID
    shift_id: UUID
    branch_id: UUID | None
    team_id: UUID | None
    employee_id: UUID | None
    valid_from: date
    valid_until: date | None


class HolidayCalendarCreate(BaseModel):
    company_id: UUID
    calendar_name: str = Field(min_length=2, max_length=120)
    calendar_year: int = Field(ge=2020, le=2100)


class HolidayCalendarOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    holiday_calendar_id: UUID
    company_id: UUID
    calendar_name: str
    calendar_year: int


class HolidayCreate(BaseModel):
    holiday_date: date
    holiday_name: str = Field(min_length=2, max_length=120)
    is_optional: bool = False


class HolidayOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    holiday_id: UUID
    holiday_calendar_id: UUID
    holiday_date: date
    holiday_name: str
    is_optional: bool


class AttendancePeriodCreate(BaseModel):
    company_id: UUID
    period_start: date
    period_end: date

    @model_validator(mode="after")
    def check_dates(self) -> AttendancePeriodCreate:
        if self.period_end < self.period_start:
            raise ValueError("period_end must be on or after period_start.")
        return self


class AttendancePeriodOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    attendance_period_id: UUID
    company_id: UUID
    period_start: date
    period_end: date
    locked_at: datetime | None
    locked_by_user_id: UUID | None


class AttendancePunchRequest(BaseModel):
    work_date: date
    punch_kind: Literal["IN", "OUT"]
    source: Literal["WEB", "MOBILE"] = "WEB"
    latitude: Decimal | None = Field(default=None, ge=-90, le=90)
    longitude: Decimal | None = Field(default=None, ge=-180, le=180)
    geo_consent_enabled: bool = False


class AttendanceRecordOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    attendance_record_id: UUID
    employee_id: UUID
    work_date: date
    check_in_at: datetime | None
    check_out_at: datetime | None
    source: str
    check_in_lat: Decimal | None
    check_in_lng: Decimal | None
    day_status: str
    attendance_period_id: UUID


class DevicePunchRow(BaseModel):
    employee_number: str = Field(min_length=2, max_length=30)
    punched_at: datetime


class DevicePunchImportRequest(BaseModel):
    branch_id: UUID
    document_id: UUID
    rows: list[DevicePunchRow] = Field(min_length=1, max_length=5000)


class DevicePunchImportOut(BaseModel):
    import_id: UUID
    branch_id: UUID
    row_count: int
    matched_count: int
    import_status: str


class ExceptionCreateRequest(BaseModel):
    attendance_record_id: UUID
    exception_type: ExceptionType


class ExceptionReviewRequest(BaseModel):
    review_status: Literal["ACCEPTED", "REJECTED"]
    review_note: str | None = Field(default=None, max_length=1000)


class AttendanceExceptionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    exception_id: UUID
    attendance_record_id: UUID
    exception_type: str
    branch_id: UUID
    department_id: UUID | None
    review_status: str
    reviewed_by_user_id: UUID | None
    review_note: str | None


class RegularisationCreate(BaseModel):
    attendance_record_id: UUID
    requested_in_at: datetime | None = None
    requested_out_at: datetime | None = None
    reason: str = Field(min_length=1, max_length=1000)

    @model_validator(mode="after")
    def check_times(self) -> RegularisationCreate:
        if self.requested_in_at is None and self.requested_out_at is None:
            raise ValueError("Provide at least one of requested_in_at or requested_out_at.")
        if self.requested_in_at and self.requested_out_at and self.requested_out_at <= self.requested_in_at:
            raise ValueError("requested_out_at must be after requested_in_at.")
        return self


class RegularisationDecide(BaseModel):
    decision: RequestDecision
    note: str | None = Field(default=None, max_length=1000)


class RegularisationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    regularisation_id: UUID
    attendance_record_id: UUID
    requested_in_at: datetime | None
    requested_out_at: datetime | None
    reason: str
    request_status: str
    decided_by_user_id: UUID | None


class LeaveTypeCreate(BaseModel):
    company_id: UUID
    leave_code: str = Field(min_length=1, max_length=20)
    leave_name: str = Field(min_length=2, max_length=120)
    is_paid: bool = True
    allows_half_day: bool = True
    requires_document_after_days: int | None = Field(default=None, ge=1, le=30)


class LeaveTypeOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    leave_type_id: UUID
    company_id: UUID
    leave_code: str
    leave_name: str
    is_paid: bool
    allows_half_day: bool
    requires_document_after_days: int | None


class LeavePolicyCreate(BaseModel):
    leave_type_id: UUID
    branch_id: UUID | None = None
    employment_type: str | None = Field(default=None, max_length=20)
    annual_entitlement: Decimal = Field(ge=0)
    accrual_frequency: AccrualFrequency = "MONTHLY"
    carry_forward_cap: Decimal | None = Field(default=None, ge=0)
    encashable: bool = False
    min_notice_days: int | None = Field(default=0, ge=0)
    approval_chain_json: dict[str, Any] = Field(default_factory=lambda: {"recommend": True, "hr_over_days": 3})
    valid_from: date
    valid_until: date | None = None

    @model_validator(mode="after")
    def check_dates(self) -> LeavePolicyCreate:
        if self.valid_until is not None and self.valid_until < self.valid_from:
            raise ValueError("valid_until must be on or after valid_from.")
        return self


class LeavePolicyOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    leave_policy_id: UUID
    leave_type_id: UUID
    branch_id: UUID | None
    employment_type: str | None
    annual_entitlement: Decimal
    accrual_frequency: str
    valid_from: date
    valid_until: date | None


class LeaveAccrualRequest(BaseModel):
    employee_id: UUID
    leave_type_id: UUID
    days: Decimal = Field(gt=0)
    effective_date: date
    reason: str = Field(default="Scheduled leave accrual", min_length=1, max_length=500)


class LeaveApplyRequest(BaseModel):
    leave_type_id: UUID
    from_date: date
    to_date: date
    half_day_session: HalfDaySession | None = None
    reason: str = Field(min_length=1, max_length=1000)
    confirm_loss_of_pay: bool = False

    @model_validator(mode="after")
    def check_dates_and_half_day(self) -> LeaveApplyRequest:
        if self.to_date < self.from_date:
            raise ValueError("to_date must be on or after from_date.")
        if self.half_day_session is not None and self.from_date != self.to_date:
            raise ValueError("Half-day leave must start and end on the same date.")
        return self


class LeaveRequestOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    leave_request_id: UUID
    employee_id: UUID
    leave_type_id: UUID
    from_date: date
    to_date: date
    half_day_session: str | None
    days_requested: Decimal
    reason: str | None
    is_loss_of_pay: bool
    request_status: str


class LeaveBalanceOut(BaseModel):
    employee_id: UUID
    leave_type_id: UUID
    balance_days: Decimal


class LeaveBalanceSummaryOut(BaseModel):
    employee_id: UUID
    leave_type_id: UUID
    leave_code: str
    leave_name: str
    balance_days: Decimal


class LeaveRecommendRequest(BaseModel):
    decision: RecommendDecision
    comment: str | None = Field(default=None, max_length=1000)


class LeaveDecideRequest(BaseModel):
    decision: RequestDecision
    comment: str | None = Field(default=None, max_length=1000)

    @model_validator(mode="after")
    def require_comment_on_reject(self) -> LeaveDecideRequest:
        if self.decision == "REJECTED" and not (self.comment and self.comment.strip()):
            raise ValueError("comment is required when rejecting leave.")
        return self


class LeaveDocumentCreate(BaseModel):
    document_id: UUID
    is_medical: bool = True
    content_type: Literal["application/pdf", "image/jpeg", "image/png"] = "application/pdf"
    size_bytes: int = Field(ge=1, le=10 * 1024 * 1024)


class LeaveDocumentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    leave_document_id: UUID
    leave_request_id: UUID
    document_id: UUID
    sensitivity_class: str
    verified_by_user_id: UUID | None
    verified_at: datetime | None
