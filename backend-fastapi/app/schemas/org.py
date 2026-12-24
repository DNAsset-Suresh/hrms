"""Pydantic v2 schemas for Module H1 – Organisation Structure & Board Governance."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

ReportingPattern = Literal["HEAD_OFFICE", "LARGE_BRANCH", "SMALL_BRANCH"]
BranchStatus = Literal["PLANNED", "ACTIVE", "CLOSED"]
RoleCategory = Literal[
    "GOVERNANCE",
    "EXECUTIVE",
    "CORPORATE_ADMIN",
    "DEPARTMENT_HIERARCHY",
    "BRANCH_LEADERSHIP",
    "BRANCH_FUNCTIONAL",
    "BRANCH_WORKFORCE",
]
PositionStatus = Literal["VACANT", "FILLED", "FROZEN", "CLOSED"]
LineType = Literal["SOLID", "DOTTED"]
DottedPurposeCode = Literal["FINANCE_POLICY", "LEGAL_POLICY", "INSPECTION_STANDARDS", "OTHER"]
BoardRole = Literal["CHAIRPERSON", "DIRECTOR", "INDEPENDENT_DIRECTOR"]
MeetingType = Literal["BOARD", "COMMITTEE", "AGM", "EGM"]
MeetingStatus = Literal["SCHEDULED", "HELD", "MINUTES_APPROVED"]


class CompanyCreate(BaseModel):
    organisation_id: UUID
    company_code: str = Field(min_length=2, max_length=20)
    legal_name: str = Field(min_length=2, max_length=200)
    payroll_currency: str = Field(default="INR", min_length=3, max_length=3)


class CompanyOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    company_id: UUID
    organisation_id: UUID
    company_code: str
    legal_name: str
    payroll_currency: str
    company_status: str


class BranchCreate(BaseModel):
    company_id: UUID
    office_id: UUID
    branch_code: str = Field(min_length=2, max_length=20)
    branch_name: str = Field(min_length=2, max_length=160)
    is_head_office: bool = False
    reporting_pattern: ReportingPattern = "SMALL_BRANCH"
    opened_on: date | None = None


class BranchCloseRequest(BaseModel):
    closed_on: date


class BranchOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    branch_id: UUID
    company_id: UUID
    office_id: UUID
    branch_code: str
    branch_name: str
    is_head_office: bool
    reporting_pattern: str
    branch_manager_position_id: UUID | None
    opened_on: date | None
    closed_on: date | None
    branch_status: str


class DepartmentCreate(BaseModel):
    company_id: UUID
    branch_id: UUID
    parent_department_id: UUID | None = None
    department_code: str = Field(min_length=2, max_length=30)
    department_name: str = Field(min_length=2, max_length=160)
    valid_from: date


class DepartmentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    department_id: UUID
    company_id: UUID
    branch_id: UUID
    parent_department_id: UUID | None
    department_code: str
    department_name: str
    head_position_id: UUID | None
    valid_from: date
    valid_until: date | None


class TeamCreate(BaseModel):
    department_id: UUID
    team_name: str = Field(min_length=2, max_length=120)
    lead_position_id: UUID | None = None


class TeamOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    team_id: UUID
    department_id: UUID
    team_name: str
    lead_position_id: UUID | None
    is_active: bool


class DesignationCreate(BaseModel):
    company_id: UUID
    designation_code: str = Field(min_length=2, max_length=40)
    title: str = Field(min_length=2, max_length=120)
    title_ta: str | None = Field(default=None, max_length=120)
    role_category: RoleCategory
    default_grade_id: UUID | None = None


class DesignationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    designation_id: UUID
    company_id: UUID
    designation_code: str
    title: str
    title_ta: str | None
    role_category: str
    default_grade_id: UUID | None
    is_active: bool


class GradeCreate(BaseModel):
    company_id: UUID
    grade_code: str = Field(min_length=1, max_length=20)
    band_min: Decimal | None = Field(default=None, ge=0)
    band_max: Decimal | None = Field(default=None, ge=0)
    currency_code: str = Field(default="INR", min_length=3, max_length=3)

    @model_validator(mode="after")
    def validate_band_range(self) -> "GradeCreate":
        if self.band_min is not None and self.band_max is not None and self.band_max < self.band_min:
            raise ValueError("band_max must be greater than or equal to band_min.")
        return self


class GradeOut(BaseModel):
    grade_id: UUID
    company_id: UUID
    grade_code: str
    band_min: Decimal | None = None
    band_max: Decimal | None = None
    currency_code: str


class PositionCreate(BaseModel):
    company_id: UUID
    position_code: str = Field(min_length=2, max_length=30)
    designation_id: UUID
    branch_id: UUID
    department_id: UUID | None = None
    team_id: UUID | None = None
    grade_id: UUID | None = None
    reports_to_position_id: UUID | None = None
    position_status: PositionStatus = "VACANT"
    valid_from: date


class PositionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    position_id: UUID
    company_id: UUID
    position_code: str
    designation_id: UUID
    branch_id: UUID
    department_id: UUID | None
    team_id: UUID | None
    grade_id: UUID | None
    reports_to_position_id: UUID | None
    position_status: str
    valid_from: date
    valid_until: date | None


class ReportingLineCreate(BaseModel):
    employee_id: UUID
    manager_employee_id: UUID
    line_type: LineType
    purpose_code: DottedPurposeCode | None = None
    valid_from: date
    replace_existing_solid: bool = False

    @model_validator(mode="after")
    def validate_line_rules(self) -> "ReportingLineCreate":
        if self.employee_id == self.manager_employee_id:
            raise ValueError("An employee cannot report to themselves.")
        if self.line_type == "DOTTED" and self.purpose_code is None:
            raise ValueError("DOTTED reporting lines require purpose_code.")
        return self


class ReportingLineCloseRequest(BaseModel):
    valid_until: date
    replacement_manager_employee_id: UUID | None = None


class ReportingLineOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    reporting_line_id: UUID
    employee_id: UUID
    manager_employee_id: UUID
    line_type: str
    purpose_code: str | None
    valid_from: date
    valid_until: date | None


class OrgChartNode(BaseModel):
    employee_id: UUID
    employee_number: str
    display_name: str
    designation_title: str
    branch_id: UUID
    branch_name: str
    department_name: str | None = None


class OrgChartEdge(BaseModel):
    employee_id: UUID
    manager_employee_id: UUID
    line_type: LineType
    purpose_code: str | None = None


class OrgChartResponse(BaseModel):
    nodes: list[OrgChartNode]
    edges: list[OrgChartEdge]


class BoardMemberCreate(BaseModel):
    company_id: UUID
    user_id: UUID
    employee_id: UUID | None = None
    board_role: BoardRole
    committees: list[str] | None = None
    term_start: date
    term_end: date | None = None


class BoardMemberOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    board_member_id: UUID
    company_id: UUID
    user_id: UUID
    employee_id: UUID | None
    board_role: str
    committees: list[str] | dict | None
    term_start: date
    term_end: date | None


class BoardMeetingCreate(BaseModel):
    company_id: UUID
    meeting_date: date
    meeting_type: MeetingType
    minutes_document_id: UUID | None = None
    meeting_status: MeetingStatus = "SCHEDULED"


class BoardMeetingOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    board_meeting_id: UUID
    company_id: UUID
    meeting_date: date
    meeting_type: str
    minutes_document_id: UUID | None
    meeting_status: str


class BoardDocumentCreate(BaseModel):
    board_meeting_id: UUID | None = None
    document_id: UUID
    title: str = Field(min_length=2, max_length=200)
    published_at: datetime | None = None


class BoardDocumentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    board_document_id: UUID
    board_meeting_id: UUID | None
    document_id: UUID
    title: str
    sensitivity_class: str
    published_at: datetime | None
