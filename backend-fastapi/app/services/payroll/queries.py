"""Read/list query services for Module H7 — Payroll Configuration, Runs & Compensation."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.models.h2_employees import HrEmployees
from app.models.h7_payroll import (
    HrEmployeeSalaries,
    HrPayrollPeriods,
    HrPayrollRuns,
    HrSalaryComponents,
    HrSalaryStructures,
    HrStatutoryRules,
)
from app.pdp.rls import apply_caller_rls_context
from app.schemas.payroll import PayrollRunOut
from app.services.payroll.runs import _to_run_out


async def list_payroll_periods(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    period_status: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrPayrollPeriods]:
    """List company payroll periods ordered from newest period_start."""
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    stmt = (
        select(HrPayrollPeriods)
        .where(HrPayrollPeriods.company_id == caller.company_id)
        .order_by(HrPayrollPeriods.period_start.desc(), HrPayrollPeriods.payroll_period_id.desc())
    )
    if period_status is not None:
        stmt = stmt.where(HrPayrollPeriods.period_status == period_status)
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def list_payroll_runs(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    payroll_period_id: UUID | None = None,
    run_status: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[PayrollRunOut]:
    """List company payroll runs ordered newest pay_date first."""
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    stmt = (
        select(HrPayrollRuns)
        .join(HrPayrollPeriods, HrPayrollPeriods.payroll_period_id == HrPayrollRuns.payroll_period_id)
        .where(HrPayrollPeriods.company_id == caller.company_id)
        .order_by(HrPayrollPeriods.pay_date.desc(), HrPayrollRuns.payroll_run_id.desc())
    )
    if payroll_period_id is not None:
        stmt = stmt.where(HrPayrollRuns.payroll_period_id == payroll_period_id)
    if run_status is not None:
        stmt = stmt.where(HrPayrollRuns.run_status == run_status)
    rows = (await session.execute(stmt.limit(limit).offset(offset))).scalars().all()
    return [_to_run_out(row) for row in rows]


async def list_salary_components(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    limit: int = 100,
    offset: int = 0,
) -> list[HrSalaryComponents]:
    """List salary components configured for the caller company."""
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    stmt = (
        select(HrSalaryComponents)
        .where(HrSalaryComponents.company_id == caller.company_id)
        .order_by(HrSalaryComponents.payslip_order.asc(), HrSalaryComponents.component_code.asc())
        .limit(limit)
        .offset(offset)
    )
    return list((await session.execute(stmt)).scalars().all())


async def list_salary_structures(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    limit: int = 100,
    offset: int = 0,
) -> list[HrSalaryStructures]:
    """List effective-dated salary structures for the caller company."""
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    stmt = (
        select(HrSalaryStructures)
        .where(HrSalaryStructures.company_id == caller.company_id)
        .order_by(HrSalaryStructures.valid_from.desc(), HrSalaryStructures.structure_name.asc())
        .limit(limit)
        .offset(offset)
    )
    return list((await session.execute(stmt)).scalars().all())


async def list_employee_salaries(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    employee_id: UUID | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrEmployeeSalaries]:
    """List employee CTC assignments within the caller company."""
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    stmt = (
        select(HrEmployeeSalaries)
        .join(HrEmployees, HrEmployees.employee_id == HrEmployeeSalaries.employee_id)
        .where(HrEmployees.company_id == caller.company_id)
        .order_by(HrEmployeeSalaries.valid_from.desc(), HrEmployeeSalaries.employee_salary_id.desc())
    )
    if employee_id is not None:
        stmt = stmt.where(HrEmployeeSalaries.employee_id == employee_id)
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def list_statutory_rules(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    scheme_code: str | None = None,
    state_code: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrStatutoryRules]:
    """List registered statutory scheme rules for the caller company."""
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    stmt = (
        select(HrStatutoryRules)
        .where(HrStatutoryRules.company_id == caller.company_id)
        .order_by(HrStatutoryRules.valid_from.desc(), HrStatutoryRules.scheme_code.asc())
    )
    if scheme_code is not None:
        stmt = stmt.where(HrStatutoryRules.scheme_code == scheme_code)
    if state_code is not None:
        stmt = stmt.where(HrStatutoryRules.state_code == state_code)
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())
