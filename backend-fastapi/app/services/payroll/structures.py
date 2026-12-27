"""Submodule B1.1 — Salary Components, Structures, Effective Compensation & Payroll Periods."""

from __future__ import annotations

from datetime import timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError
from app.models.h2_employees import HrEmployees
from app.models.h7_payroll import (
    HrEmployeeSalaries,
    HrPayrollPeriods,
    HrSalaryComponents,
    HrSalaryStructureComponents,
    HrSalaryStructures,
    HrStatutoryRules,
)
from app.pdp.rls import apply_caller_rls_context
from app.schemas.payroll import (
    EmployeeSalaryAssignRequest,
    PayrollPeriodCreate,
    SalaryComponentCreate,
    SalaryStructureCreate,
    StatutoryRuleCreate,
)
from app.services.outbox import enqueue_outbox_event


async def create_salary_component(
    session: AsyncSession, caller: CallerIdentity, payload: SalaryComponentCreate
) -> HrSalaryComponents:
    """Create a company salary component ensuring unique uppercase code."""
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    dup = (
        await session.execute(
            select(HrSalaryComponents.component_id).where(
                HrSalaryComponents.company_id == caller.company_id,
                HrSalaryComponents.component_code == payload.component_code.upper(),
            )
        )
    ).scalar_one_or_none()
    if dup is not None:
        raise ConflictError("Salary component code already exists in company.")

    comp = HrSalaryComponents(
        company_id=caller.company_id,
        component_code=payload.component_code.upper(),
        component_type=payload.component_type,
        calculation_type=payload.calculation_type,
        formula=payload.formula,
        is_taxable=payload.is_taxable,
        payslip_order=payload.payslip_order,
        created_by_user_id=caller.user_id,
    )
    session.add(comp)
    await session.commit()
    await session.refresh(comp)
    return comp


async def _ensure_company_components(
    session: AsyncSession, company_id: UUID, component_ids: list[UUID]
) -> None:
    requested = set(component_ids)
    if not requested:
        return
    found = set(
        (
            await session.execute(
                select(HrSalaryComponents.component_id).where(
                    HrSalaryComponents.company_id == company_id,
                    HrSalaryComponents.component_id.in_(requested),
                )
            )
        )
        .scalars()
        .all()
    )
    if found != requested:
        raise NotFoundError("Salary component")


async def _ensure_company_structure(
    session: AsyncSession, company_id: UUID, salary_structure_id: UUID
) -> None:
    found = (
        await session.execute(
            select(HrSalaryStructures.salary_structure_id).where(
                HrSalaryStructures.salary_structure_id == salary_structure_id,
                HrSalaryStructures.company_id == company_id,
            )
        )
    ).scalar_one_or_none()
    if found is None:
        raise NotFoundError("Salary structure")


async def create_salary_structure(
    session: AsyncSession, caller: CallerIdentity, payload: SalaryStructureCreate
) -> HrSalaryStructures:
    """Create an effective-dated salary structure and its company-owned component links."""
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    await _ensure_company_components(
        session, caller.company_id, [item.component_id for item in payload.components]
    )
    structure = HrSalaryStructures(
        company_id=caller.company_id,
        structure_name=payload.structure_name,
        valid_from=payload.valid_from,
        valid_until=payload.valid_until,
        created_by_user_id=caller.user_id,
    )
    session.add(structure)
    await session.flush()

    for item in payload.components:
        session.add(
            HrSalaryStructureComponents(
                salary_structure_id=structure.salary_structure_id,
                component_id=item.component_id,
                override_formula=item.override_formula,
            )
        )

    await session.commit()
    await session.refresh(structure)
    return structure


async def _ensure_company_employee(session: AsyncSession, company_id: UUID, employee_id: UUID) -> None:
    stmt = select(HrEmployees.employee_id).where(
        HrEmployees.employee_id == employee_id,
        HrEmployees.company_id == company_id,
    )
    if isinstance(session, AsyncSession):
        stmt = stmt.with_for_update()
    emp_id = (await session.execute(stmt)).scalar_one_or_none()
    if emp_id is None:
        raise NotFoundError("Employee")


async def _close_prior_active_salary(session: AsyncSession, payload: EmployeeSalaryAssignRequest) -> None:
    priors = (
        (
            await session.execute(
                select(HrEmployeeSalaries).where(
                    HrEmployeeSalaries.employee_id == payload.employee_id,
                    HrEmployeeSalaries.valid_until.is_(None),
                )
            )
        )
        .scalars()
        .all()
    )
    if not priors:
        return
    close_date = payload.valid_from - timedelta(days=1)
    for prior in priors:
        prior.valid_until = close_date if close_date >= prior.valid_from else payload.valid_from
    await session.flush()


# @nist ac-3 "Maker-checker SoD and company-scoped entity ownership on employee salary assignment"
async def assign_employee_salary(
    session: AsyncSession, caller: CallerIdentity, payload: EmployeeSalaryAssignRequest
) -> HrEmployeeSalaries:
    """Assign effective-dated compensation with SoD and non-negative validation (HR-FSD-023)."""
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    if payload.approved_by_user_id == caller.user_id:
        raise ForbiddenError(
            "Segregation of duties: creator cannot self-approve employee salary assignment.",
            code="SOD_VIOLATION",
        )
    await _ensure_company_employee(session, caller.company_id, payload.employee_id)
    await _ensure_company_structure(session, caller.company_id, payload.salary_structure_id)
    await _close_prior_active_salary(session, payload)

    salary = HrEmployeeSalaries(
        employee_id=payload.employee_id,
        salary_structure_id=payload.salary_structure_id,
        annual_ctc=payload.annual_ctc,
        currency_code=payload.currency_code.upper(),
        valid_from=payload.valid_from,
        approved_by_user_id=payload.approved_by_user_id,
        created_by_user_id=caller.user_id,
    )
    session.add(salary)
    await session.flush()

    enqueue_outbox_event(
        session,
        aggregate_type="SALARY",
        aggregate_id=salary.employee_salary_id,
        event_type="SalaryAssigned",
        payload={
            "employee_salary_id": salary.employee_salary_id,
            "employee_id": salary.employee_id,
            "salary_structure_id": salary.salary_structure_id,
            "valid_from": salary.valid_from.isoformat(),
        },
    )
    await session.commit()
    await session.refresh(salary)
    return salary


async def create_statutory_rule(
    session: AsyncSession, caller: CallerIdentity, payload: StatutoryRuleCreate
) -> HrStatutoryRules:
    """Register a state-aware statutory rule revision."""
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    rule = HrStatutoryRules(
        company_id=caller.company_id,
        scheme_code=payload.scheme_code,
        state_code=payload.state_code,
        rule_json=payload.rule_json,
        valid_from=payload.valid_from,
        valid_until=payload.valid_until,
        reviewed_by=payload.reviewed_by,
        created_by_user_id=caller.user_id,
    )
    session.add(rule)
    await session.commit()
    await session.refresh(rule)
    return rule


async def create_payroll_period(
    session: AsyncSession, caller: CallerIdentity, payload: PayrollPeriodCreate
) -> HrPayrollPeriods:
    """Open a new company payroll period."""
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    period = HrPayrollPeriods(
        company_id=caller.company_id,
        period_start=payload.period_start,
        period_end=payload.period_end,
        pay_date=payload.pay_date,
        period_status="OPEN",
        created_by_user_id=caller.user_id,
    )
    session.add(period)
    await session.commit()
    await session.refresh(period)
    return period
