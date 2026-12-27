"""Pydantic v2 schemas for Module H7 — Payroll, Statutory Rules & BTP FMS Boundary."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

ComponentType = Literal["EARNING", "DEDUCTION", "EMPLOYER_CONTRIBUTION", "REIMBURSEMENT"]
CalculationType = Literal["FIXED", "PERCENT_OF", "FORMULA", "STATUTORY"]
SchemeCode = Literal["PF", "ESI", "PT", "TDS", "LWF"]
RunType = Literal["REGULAR", "OFF_CYCLE", "FNF"]
ExportType = Literal["BANK_FILE", "JOURNAL", "STATUTORY_RETURN"]


class SalaryComponentCreate(BaseModel):
    """Create a salary earning, deduction, contribution, or reimbursement component."""

    component_code: str = Field(min_length=2, max_length=30)
    component_type: ComponentType
    calculation_type: CalculationType
    formula: str | None = Field(default=None, max_length=500)
    is_taxable: bool = True
    payslip_order: int = Field(ge=1, le=200)


class SalaryComponentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    component_id: UUID
    company_id: UUID
    component_code: str
    component_type: str
    calculation_type: str
    formula: str | None = None
    is_taxable: bool
    payslip_order: int


class StructureComponentInput(BaseModel):
    component_id: UUID
    override_formula: str | None = Field(default=None, max_length=500)


class SalaryStructureCreate(BaseModel):
    """Create an effective-dated salary structure template (HR-FSD-023)."""

    structure_name: str = Field(min_length=2, max_length=120)
    valid_from: date
    valid_until: date | None = None
    components: list[StructureComponentInput] = Field(min_length=1, max_length=40)

    @model_validator(mode="after")
    def _validate_dates(self) -> SalaryStructureCreate:
        if self.valid_until is not None and self.valid_until < self.valid_from:
            raise ValueError("valid_until cannot precede valid_from.")
        return self


class SalaryStructureOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    salary_structure_id: UUID
    company_id: UUID
    structure_name: str
    valid_from: date
    valid_until: date | None = None


class EmployeeSalaryAssignRequest(BaseModel):
    """Assign effective-dated compensation (RESTRICTED_PAYROLL) with approver SoD."""

    employee_id: UUID
    salary_structure_id: UUID
    annual_ctc: Decimal = Field(ge=Decimal("0.00"), max_digits=18, decimal_places=2)
    currency_code: str = Field(default="INR", min_length=3, max_length=3)
    valid_from: date
    approved_by_user_id: UUID


class EmployeeSalaryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    employee_salary_id: UUID
    employee_id: UUID
    salary_structure_id: UUID
    annual_ctc: Decimal
    currency_code: str
    valid_from: date
    valid_until: date | None = None
    approved_by_user_id: UUID


class StatutoryRuleCreate(BaseModel):
    """Effective-dated statutory scheme rule reviewed by a qualified adviser (HR-FR-032)."""

    scheme_code: SchemeCode
    state_code: str | None = Field(default=None, max_length=10)
    rule_json: dict[str, Any]
    valid_from: date
    valid_until: date | None = None
    reviewed_by: str = Field(min_length=2, max_length=160)

    @model_validator(mode="after")
    def _validate_dates(self) -> StatutoryRuleCreate:
        if self.valid_until is not None and self.valid_until < self.valid_from:
            raise ValueError("valid_until cannot precede valid_from.")
        return self


class StatutoryRuleOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    statutory_rule_id: UUID
    company_id: UUID
    scheme_code: str
    state_code: str | None = None
    rule_json: dict[str, Any]
    valid_from: date
    valid_until: date | None = None
    reviewed_by: str | None = None


class PayrollPeriodCreate(BaseModel):
    period_start: date
    period_end: date
    pay_date: date

    @model_validator(mode="after")
    def _validate_period(self) -> PayrollPeriodCreate:
        if self.period_end < self.period_start:
            raise ValueError("period_end cannot precede period_start.")
        return self


class PayrollPeriodOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    payroll_period_id: UUID
    company_id: UUID
    period_start: date
    period_end: date
    pay_date: date
    period_status: str


class PayrollRunExecuteRequest(BaseModel):
    """Calculate payroll for a company and period (HR-FSD-024)."""

    payroll_period_id: UUID
    run_type: RunType = "REGULAR"
    currency_code: str = Field(default="INR", min_length=3, max_length=3)
    employee_ids: list[UUID] | None = None
    require_attendance_locked: bool = True
    state_code: str = Field(default="TN", min_length=2, max_length=10)


class PayrollSubmitRequest(BaseModel):
    variance_note: str | None = Field(default=None, max_length=2000)


class PayrollRunOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    payroll_run_id: UUID
    payroll_period_id: UUID
    run_type: str
    prepared_by_user_id: UUID
    submitted_at: datetime | None = None
    variance_note: str | None = None
    finalised_by_user_id: UUID | None = None
    finalised_at: datetime | None = None
    gross_total: Decimal | None = None
    net_total: Decimal | None = None
    currency_code: str
    run_status: str
    variance_pct: Decimal | None = None
    variance_note_required: bool = False
    calculation_errors: list[dict[str, Any]] = Field(default_factory=list)


class PayrollResultFmsLineOut(BaseModel):
    """Net-pay line with tokenised bank account summary for BTP FMS disbursement (Flow #19)."""

    payroll_result_id: UUID
    employee_id: UUID
    paid_days: Decimal
    lop_days: Decimal
    gross_pay: Decimal
    total_deductions: Decimal
    net_pay: Decimal
    currency_code: str
    account_token: str | None = None
    account_last4: str | None = None
    ifsc_code: str | None = None


class PayslipOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    payslip_id: UUID
    payroll_result_id: UUID
    document_id: UUID
    published_at: datetime


class PayrollExportCreate(BaseModel):
    export_type: ExportType
    document_id: UUID
    content_digest_input: str = Field(min_length=1, max_length=10000)


class PayrollExportOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    payroll_export_id: UUID
    payroll_run_id: UUID
    export_type: str
    document_id: UUID
    checksum_sha256: str
    exported_by_user_id: UUID
    exported_at: datetime


class FmsEventIngestRequest(BaseModel):
    """Inbound BTP FMS integration event payload (Flow #20)."""

    message_id: str = Field(min_length=3, max_length=120)
    event_type: Literal["SalaryPaymentCompleted", "ExpenseApproved"]
    correlation_id: str = Field(min_length=1, max_length=80)
    payload: dict[str, Any]


class FmsBoundaryEmployeeProjectionOut(BaseModel):
    """Read-only HRMS projection for BTP FMS expenses & branch finance (HR-FR-035..036)."""

    employee_id: UUID
    employee_number: str
    branch_id: UUID
    solid_manager_employee_id: UUID | None = None
    account_token: str | None = None
    account_last4: str | None = None
    ifsc_code: str | None = None
    is_associate_finance_officer: bool = False
