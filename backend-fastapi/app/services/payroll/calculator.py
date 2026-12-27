"""Submodule B1.2 — Pure Financial Math, Statutory Snapshots & Per-Employee Calculation."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import NotFoundError, ValidationAppError
from app.models.h2_employees import HrEmployees
from app.models.h6_leave import HrLeaveRequests
from app.models.h7_payroll import (
    HrEmployeeSalaries,
    HrPayrollPeriods,
    HrPayrollResultLines,
    HrPayrollResults,
    HrPayrollRuns,
    HrSalaryComponents,
    HrStatutoryRules,
)
from app.services.payroll.fms_reimbursements import consume_pending_fms_reimbursements
from app.services.statutory import (
    TWO_DP,
    ZERO,
    calculate_esi,
    calculate_lwf,
    calculate_monthly_tds,
    calculate_pf,
    calculate_professional_tax,
)

VARIANCE_NOTE_THRESHOLD_PCT = Decimal("10.00")
BASIC_SHARE_OF_CTC = Decimal("0.50")
MONTHS_PER_YEAR = Decimal(12)


def compute_variance_pct(
    current_net_total: Decimal, prior_net_total: Decimal | None
) -> tuple[Decimal | None, bool]:
    """Return variance percentage vs prior regular run and whether variance_note is mandatory."""
    if prior_net_total is None or prior_net_total <= ZERO:
        return None, False
    pct = ((current_net_total - prior_net_total) / prior_net_total * Decimal(100)).quantize(
        TWO_DP, rounding=ROUND_HALF_UP
    )
    return pct, abs(pct) > VARIANCE_NOTE_THRESHOLD_PCT


def compute_prorated_gross(
    *,
    annual_ctc: Decimal,
    total_period_days: int,
    lop_days: Decimal,
) -> tuple[Decimal, Decimal, Decimal]:
    """Return (full_month_gross, prorated_gross, paid_days) rounded to 2 decimal places."""
    if total_period_days <= 0:
        raise ValidationAppError("Payroll period must span at least one day.")
    full_month_gross = (annual_ctc / MONTHS_PER_YEAR).quantize(TWO_DP, rounding=ROUND_HALF_UP)
    paid_days = max(Decimal(total_period_days) - max(lop_days, ZERO), ZERO)
    prorated = (full_month_gross * paid_days / Decimal(total_period_days)).quantize(
        TWO_DP, rounding=ROUND_HALF_UP
    )
    return full_month_gross, prorated, paid_days


async def load_run_and_period(
    session: AsyncSession,
    company_id: UUID,
    payroll_run_id: UUID,
    *,
    lock_run: bool = False,
) -> tuple[HrPayrollRuns, HrPayrollPeriods]:
    """Fetch a payroll run and verify its period belongs to caller's company."""
    run_stmt = select(HrPayrollRuns).where(HrPayrollRuns.payroll_run_id == payroll_run_id)
    if lock_run and isinstance(session, AsyncSession):
        run_stmt = run_stmt.with_for_update()
    run = (await session.execute(run_stmt)).scalar_one_or_none()
    if run is None:
        raise NotFoundError("Payroll run")
    period = (
        await session.execute(
            select(HrPayrollPeriods).where(
                HrPayrollPeriods.payroll_period_id == run.payroll_period_id,
                HrPayrollPeriods.company_id == company_id,
            )
        )
    ).scalar_one_or_none()
    if period is None:
        raise NotFoundError("Payroll period")
    return run, period


async def fetch_prior_finalised_net(
    session: AsyncSession, company_id: UUID, *, exclude_run_id: UUID | None = None
) -> Decimal | None:
    """Return net_total of the most recent FINALISED REGULAR run for variance comparison."""
    stmt = (
        select(HrPayrollRuns.net_total)
        .join(HrPayrollPeriods, HrPayrollPeriods.payroll_period_id == HrPayrollRuns.payroll_period_id)
        .where(
            HrPayrollPeriods.company_id == company_id,
            HrPayrollRuns.run_type == "REGULAR",
            HrPayrollRuns.run_status == "FINALISED",
        )
        .order_by(HrPayrollRuns.finalised_at.desc())
        .limit(1)
    )
    if exclude_run_id is not None:
        stmt = stmt.where(HrPayrollRuns.payroll_run_id != exclude_run_id)
    return (await session.execute(stmt)).scalar_one_or_none()


async def load_active_statutory_map(
    session: AsyncSession, company_id: UUID, as_of: date, state_code: str
) -> dict[str, dict[str, Any]]:
    """Resolve effective-dated statutory rule configs per scheme for state_code."""
    rules = (
        await session.execute(
            select(HrStatutoryRules)
            .where(
                HrStatutoryRules.company_id == company_id,
                HrStatutoryRules.valid_from <= as_of,
                (HrStatutoryRules.valid_until.is_(None)) | (HrStatutoryRules.valid_until >= as_of),
            )
            .order_by(HrStatutoryRules.valid_from.desc())
        )
    ).scalars().all()
    selected: dict[str, dict[str, Any]] = {}
    for rule in rules:
        if rule.state_code is not None and rule.state_code != state_code:
            continue
        selected.setdefault(rule.scheme_code, dict(rule.rule_json or {}))
    return selected


async def _sum_approved_lop_days(
    session: AsyncSession, employee_id: UUID, period_start: date, period_end: date
) -> Decimal:
    leaves = (
        await session.execute(
            select(HrLeaveRequests).where(
                HrLeaveRequests.employee_id == employee_id,
                HrLeaveRequests.is_loss_of_pay.is_(True),
                HrLeaveRequests.request_status == "APPROVED",
                HrLeaveRequests.from_date <= period_end,
                HrLeaveRequests.to_date >= period_start,
            )
        )
    ).scalars().all()
    return sum((req.days_requested for req in leaves), ZERO)


async def _sum_pending_fms_reimbursements(
    session: AsyncSession,
    employee_id: UUID,
    *,
    company_id: UUID | None = None,
    payroll_run_id: UUID | None = None,
) -> Decimal:
    total, _ = await consume_pending_fms_reimbursements(
        session, employee_id, company_id=company_id, payroll_run_id=payroll_run_id
    )
    return total


async def _ensure_stat_component(
    session: AsyncSession,
    *,
    company_id: UUID,
    user_id: UUID,
    cache: dict[str, UUID],
    code: str,
    comp_type: str,
    order: int,
) -> UUID:
    if code in cache:
        return cache[code]
    existing = (
        await session.execute(
            select(HrSalaryComponents).where(
                HrSalaryComponents.company_id == company_id,
                HrSalaryComponents.component_code == code,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        cache[code] = existing.component_id
        return existing.component_id

    created = HrSalaryComponents(
        company_id=company_id,
        component_code=code,
        component_type=comp_type,
        calculation_type="STATUTORY" if comp_type == "DEDUCTION" else "FIXED",
        is_taxable=comp_type == "EARNING",
        payslip_order=order,
        created_by_user_id=user_id,
    )
    session.add(created)
    await session.flush()
    cache[code] = created.component_id
    return created.component_id


async def _load_active_employee_salary(
    session: AsyncSession, employee_id: UUID, period: HrPayrollPeriods
) -> HrEmployeeSalaries | None:
    return (
        await session.execute(
            select(HrEmployeeSalaries)
            .where(
                HrEmployeeSalaries.employee_id == employee_id,
                HrEmployeeSalaries.valid_from <= period.period_end,
                (HrEmployeeSalaries.valid_until.is_(None))
                | (HrEmployeeSalaries.valid_until >= period.period_start),
            )
            .order_by(HrEmployeeSalaries.valid_from.desc())
            .limit(1)
        )
    ).scalar_one_or_none()


async def _persist_employee_result_lines(
    session: AsyncSession,
    *,
    caller: CallerIdentity,
    payroll_result_id: UUID,
    cache: dict[str, UUID],
    line_specs: list[tuple[str, str, int, Decimal, dict[str, Any]]],
) -> None:
    for code, c_type, order, amt, basis in line_specs:
        if amt <= ZERO and code != "GROSS_PAY":
            continue
        comp_id = await _ensure_stat_component(
            session,
            company_id=caller.company_id,
            user_id=caller.user_id,
            cache=cache,
            code=code,
            comp_type=c_type,
            order=order,
        )
        session.add(
            HrPayrollResultLines(
                payroll_result_id=payroll_result_id,
                component_id=comp_id,
                amount=amt,
                calculation_basis=basis,
            )
        )


@dataclass(frozen=True)
class EmployeeCalcContext:
    """Immutable run parameters shared across per-employee payroll calculations."""

    caller: CallerIdentity
    run: HrPayrollRuns
    period: HrPayrollPeriods
    total_days: int
    state_code: str
    statutory_rules: dict[str, dict[str, Any]]
    comp_cache: dict[str, UUID]


def _compute_statutory_lines(
    *,
    annual_ctc: Decimal,
    full_gross: Decimal,
    prorated_gross: Decimal,
    reimb: Decimal,
    ctx: EmployeeCalcContext,
    reimb_message_ids: list[str] | None = None,
) -> tuple[Decimal, Decimal, Decimal, list[tuple[str, str, int, Decimal, dict[str, Any]]]]:
    basic = (prorated_gross * BASIC_SHARE_OF_CTC).quantize(TWO_DP, rounding=ROUND_HALF_UP)
    pf_amt, pf_b = calculate_pf(basic, ctx.statutory_rules.get("PF"))
    esi_amt, esi_b = calculate_esi(full_gross, prorated_gross, ctx.statutory_rules.get("ESI"))
    pt_amt, pt_b = calculate_professional_tax(
        prorated_gross,
        state_code=ctx.state_code,
        month=ctx.period.period_end.month,
        rule_json=ctx.statutory_rules.get("PT"),
    )
    tds_amt, tds_b = calculate_monthly_tds(annual_ctc, ctx.statutory_rules.get("TDS"))
    lwf_amt, lwf_b = calculate_lwf(prorated_gross, ctx.statutory_rules.get("LWF"))
    deductions = pf_amt + esi_amt + pt_amt + tds_amt + lwf_amt
    emp_gross = (prorated_gross + reimb).quantize(TWO_DP, rounding=ROUND_HALF_UP)
    net_pay = max(emp_gross - deductions, ZERO).quantize(TWO_DP, rounding=ROUND_HALF_UP)
    lines: list[tuple[str, str, int, Decimal, dict[str, Any]]] = [
        ("GROSS_PAY", "EARNING", 1, prorated_gross, {"annual_ctc_basis": "prorated"}),
        ("PF_EE", "DEDUCTION", 10, pf_amt, pf_b),
        ("ESI_EE", "DEDUCTION", 11, esi_amt, esi_b),
        ("PT", "DEDUCTION", 12, pt_amt, pt_b),
        ("TDS", "DEDUCTION", 13, tds_amt, tds_b),
        ("LWF", "DEDUCTION", 14, lwf_amt, lwf_b),
    ]
    if reimb > ZERO:
        lines.append(
            (
                "FMS_REIMB",
                "REIMBURSEMENT",
                5,
                reimb,
                {"source": "ExpenseApproved", "message_ids": reimb_message_ids or []},
            )
        )
    return emp_gross, deductions, net_pay, lines


async def calculate_single_employee_result(
    session: AsyncSession, emp: HrEmployees, ctx: EmployeeCalcContext
) -> tuple[Decimal, Decimal] | None:
    """Compute & persist one employee's payroll result and lines; returns None if salary missing."""
    salary = await _load_active_employee_salary(session, emp.employee_id, ctx.period)
    if salary is None:
        return None
    lop_days = await _sum_approved_lop_days(
        session, emp.employee_id, ctx.period.period_start, ctx.period.period_end
    )
    reimb, reimb_message_ids = await consume_pending_fms_reimbursements(
        session,
        emp.employee_id,
        company_id=ctx.caller.company_id,
        payroll_run_id=ctx.run.payroll_run_id,
    )
    full_gross, prorated_gross, paid_days = compute_prorated_gross(
        annual_ctc=salary.annual_ctc, total_period_days=ctx.total_days, lop_days=lop_days
    )
    emp_gross, deductions, net_pay, lines = _compute_statutory_lines(
        annual_ctc=salary.annual_ctc,
        full_gross=full_gross,
        prorated_gross=prorated_gross,
        reimb=reimb,
        ctx=ctx,
        reimb_message_ids=reimb_message_ids,
    )
    res_row = HrPayrollResults(
        payroll_run_id=ctx.run.payroll_run_id,
        employee_id=emp.employee_id,
        paid_days=paid_days,
        lop_days=lop_days,
        gross_pay=emp_gross,
        total_deductions=deductions,
        net_pay=net_pay,
        currency_code=ctx.run.currency_code,
    )
    session.add(res_row)
    await session.flush()
    await _persist_employee_result_lines(
        session,
        caller=ctx.caller,
        payroll_result_id=res_row.payroll_result_id,
        cache=ctx.comp_cache,
        line_specs=lines,
    )
    return emp_gross, net_pay
