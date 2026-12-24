"""Module H7 – Payroll (11 tables) — SQLAlchemy 2.0 models (BTP HRMS DB 1.3)."""

from __future__ import annotations

from datetime import date, datetime, time
from decimal import Decimal
from typing import Any
from uuid import UUID

from geoalchemy2 import Geography
from sqlalchemy import Boolean, CheckConstraint, Date, DateTime, ForeignKey, Index, Integer, LargeBinary, Numeric, SmallInteger, String, Text, Time, text
from sqlalchemy.dialects.postgresql import ARRAY, CHAR, JSONB, UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import AuditColumnsMixin, Base, new_uuid


class HrSalaryComponents(Base, AuditColumnsMixin):
    """Purpose: Earnings, deductions and contributions."""

    __tablename__ = "hr_salary_components"

    component_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    component_code: Mapped[str] = mapped_column(
        String(30), nullable=False, comment="Code",
    )
    component_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="EARNING, DEDUCTION, EMPLOYER_CONTRIBUTION, REIMBURSEMENT",
    )
    calculation_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="FIXED, PERCENT_OF, FORMULA, STATUTORY",
    )
    formula: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="Expression",
    )
    is_taxable: Mapped[bool] = mapped_column(
        Boolean, nullable=False, comment="Taxable",
    )
    payslip_order: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, comment="Order",
    )

class HrSalaryStructures(Base, AuditColumnsMixin):
    """Purpose: Structure templates."""

    __tablename__ = "hr_salary_structures"

    salary_structure_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    structure_name: Mapped[str] = mapped_column(
        String(120), nullable=False, comment="Name",
    )
    valid_from: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Start",
    )
    valid_until: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="End",
    )

class HrSalaryStructureComponents(Base):
    """Purpose: Components in a structure."""

    __tablename__ = "hr_salary_structure_components"

    structure_component_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    salary_structure_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_salary_structures.salary_structure_id"), nullable=False, comment="Structure",
    )
    component_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_salary_components.component_id"), nullable=False, comment="Component",
    )
    override_formula: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="Override",
    )

class HrEmployeeSalaries(Base, AuditColumnsMixin):
    """Purpose: Employee compensation (RESTRICTED_PAYROLL)."""

    __tablename__ = "hr_employee_salaries"

    employee_salary_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    salary_structure_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_salary_structures.salary_structure_id"), nullable=False, comment="Structure",
    )
    annual_ctc: Mapped[Decimal] = mapped_column(
        Numeric(18, 2), nullable=False, comment="Annual CTC",
    )
    currency_code: Mapped[str] = mapped_column(
        CHAR(3), nullable=False, comment="Currency",
    )
    valid_from: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Start",
    )
    valid_until: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="End",
    )
    approved_by_user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Approver",
    )

class HrStatutoryRules(Base, AuditColumnsMixin):
    """Purpose: Effective-dated statutory rule configuration."""

    __tablename__ = "hr_statutory_rules"

    statutory_rule_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    scheme_code: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="PF, ESI, PT, TDS, LWF",
    )
    state_code: Mapped[str | None] = mapped_column(
        String(10), nullable=True, comment="State where state-specific",
    )
    rule_json: Mapped[dict | list] = mapped_column(
        JSONB, nullable=False, comment="Rates, ceilings, slabs",
    )
    valid_from: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Start",
    )
    valid_until: Mapped[date | None] = mapped_column(
        Date, nullable=True, comment="End",
    )
    reviewed_by: Mapped[str | None] = mapped_column(
        String(160), nullable=True, comment="Adviser reference",
    )

class HrPayrollPeriods(Base, AuditColumnsMixin):
    """Purpose: Payroll periods."""

    __tablename__ = "hr_payroll_periods"

    payroll_period_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_companies.company_id"), nullable=False, comment="Company",
    )
    period_start: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Start",
    )
    period_end: Mapped[date] = mapped_column(
        Date, nullable=False, comment="End",
    )
    pay_date: Mapped[date] = mapped_column(
        Date, nullable=False, comment="Pay date",
    )
    period_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="OPEN, PROCESSING, FINALISED, LOCKED",
    )

class HrPayrollRuns(Base, AuditColumnsMixin):
    """Purpose: Payroll runs."""

    __tablename__ = "hr_payroll_runs"

    payroll_run_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    payroll_period_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_payroll_periods.payroll_period_id"), nullable=False, comment="Period",
    )
    run_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="REGULAR, OFF_CYCLE, FNF",
    )
    prepared_by_user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Preparer",
    )
    submitted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Submitted",
    )
    variance_note: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="Variance explanation",
    )
    finalised_by_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, comment="Finaliser (≠ preparer)",
    )
    finalised_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="Finalised",
    )
    gross_total: Mapped[Decimal | None] = mapped_column(
        Numeric(18, 2), nullable=True, comment="Gross",
    )
    net_total: Mapped[Decimal | None] = mapped_column(
        Numeric(18, 2), nullable=True, comment="Net",
    )
    currency_code: Mapped[str] = mapped_column(
        CHAR(3), nullable=False, comment="Currency",
    )
    run_status: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="DRAFT, CALCULATED, SUBMITTED, FINALISED, CANCELLED",
    )

class HrPayrollResults(Base):
    """Purpose: Per-employee results."""

    __tablename__ = "hr_payroll_results"

    payroll_result_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    payroll_run_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_payroll_runs.payroll_run_id"), nullable=False, comment="Run",
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_employees.employee_id"), nullable=False, comment="Employee",
    )
    paid_days: Mapped[Decimal] = mapped_column(
        Numeric(6, 2), nullable=False, comment="Paid days",
    )
    lop_days: Mapped[Decimal] = mapped_column(
        Numeric(6, 2), nullable=False, comment="LOP days",
    )
    gross_pay: Mapped[Decimal] = mapped_column(
        Numeric(18, 2), nullable=False, comment="Gross",
    )
    total_deductions: Mapped[Decimal] = mapped_column(
        Numeric(18, 2), nullable=False, comment="Deductions",
    )
    net_pay: Mapped[Decimal] = mapped_column(
        Numeric(18, 2), nullable=False, comment="Net",
    )
    currency_code: Mapped[str] = mapped_column(
        CHAR(3), nullable=False, comment="Currency",
    )

class HrPayrollResultLines(Base):
    """Purpose: Component lines."""

    __tablename__ = "hr_payroll_result_lines"

    result_line_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    payroll_result_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_payroll_results.payroll_result_id"), nullable=False, comment="Result",
    )
    component_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_salary_components.component_id"), nullable=False, comment="Component",
    )
    amount: Mapped[Decimal] = mapped_column(
        Numeric(18, 2), nullable=False, comment="Amount",
    )
    calculation_basis: Mapped[dict | list | None] = mapped_column(
        JSONB, nullable=True, comment="Basis snapshot",
    )

class HrPayslips(Base):
    """Purpose: Published payslips."""

    __tablename__ = "hr_payslips"

    payslip_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    payroll_result_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_payroll_results.payroll_result_id"), unique=True, nullable=False, comment="Result",
    )
    document_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Payslip PDF",
    )
    published_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, comment="Published",
    )

class HrPayrollExports(Base):
    """Purpose: Bank files and journals for finance."""

    __tablename__ = "hr_payroll_exports"

    payroll_export_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=new_uuid, nullable=False, comment="ID",
    )
    payroll_run_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("hr_payroll_runs.payroll_run_id"), nullable=False, comment="Run",
    )
    export_type: Mapped[str] = mapped_column(
        String(20), nullable=False, comment="BANK_FILE, JOURNAL, STATUTORY_RETURN",
    )
    document_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="File",
    )
    checksum_sha256: Mapped[str] = mapped_column(
        CHAR(64), nullable=False, comment="Checksum",
    )
    exported_by_user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, comment="Exporter",
    )
    exported_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, comment="Time",
    )
