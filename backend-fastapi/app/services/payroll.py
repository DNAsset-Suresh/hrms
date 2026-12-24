"""Module H7 — Payroll Engine, SoD Finalisation, Payslips & BTP FMS Boundary Services."""

from __future__ import annotations

import hashlib
from datetime import date, datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h1_org import HrReportingLines
from app.models.h2_employees import (
    HrEmployeeAssignments,
    HrEmployeeBankAccounts,
    HrEmployees,
)
from app.models.h4_lifecycle import HrLifecycleEvents, HrSeparations
from app.models.h5_attendance import HrAttendancePeriods
from app.models.h6_leave import HrLeaveRequests
from app.models.h7_payroll import (
    HrEmployeeSalaries,
    HrPayrollExports,
    HrPayrollPeriods,
    HrPayrollResultLines,
    HrPayrollResults,
    HrPayrollRuns,
    HrPayslips,
    HrSalaryComponents,
    HrSalaryStructureComponents,
    HrSalaryStructures,
    HrStatutoryRules,
)
from app.models.outbox import HrInboxEvent
from app.schemas.payroll import (
    EmployeeSalaryAssignRequest,
    FmsBoundaryEmployeeProjectionOut,
    FmsEventIngestRequest,
    PayrollExportCreate,
    PayrollPeriodCreate,
    PayrollResultFmsLineOut,
    PayrollRunExecuteRequest,
    PayrollRunOut,
    PayrollSubmitRequest,
    SalaryComponentCreate,
    SalaryStructureCreate,
    StatutoryRuleCreate,
)
from app.services.outbox import enqueue_outbox_event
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
FINALISE_DISALLOWED_ROLES = frozenset(
    {"HR_ADMIN", "BRANCH_MANAGER", "ASSOCIATE_FINANCE_OFFICER"}
)
FINALISE_ALLOWED_ROLES = frozenset({"FINANCIAL_ADMIN", "CFO"})
MONTHS_PER_YEAR = Decimal("12")


def assert_finaliser_allowed(
    *,
    caller: CallerIdentity,
    prepared_by_user_id: UUID,
) -> None:
    """Enforce HR-FR-033 SoD, Financial Admin/CFO restriction, and MFA step-up."""
    roles = set(caller.roles)
    if not (roles & FINALISE_ALLOWED_ROLES):
        raise ForbiddenError(
            "Only Financial Administrator or CFO can finalise payroll.",
            code="RESTRICTED_CLASS",
        )
    if (roles & FINALISE_DISALLOWED_ROLES) and not (roles & FINALISE_ALLOWED_ROLES):
        raise ForbiddenError(
            "HR Admin, Branch Manager, and Associate Finance Officer cannot finalise payroll.",
            code="SOD_VIOLATION",
        )
    if caller.user_id == prepared_by_user_id:
        raise ForbiddenError(
            "Segregation of duties: payroll preparer cannot finalise their own run.",
            code="SOD_VIOLATION",
        )
    if not caller.mfa_verified:
        raise ForbiddenError(
            "Step-up MFA verification is required to finalise payroll.",
            code="MFA_REQUIRED",
        )


def compute_variance_pct(
    current_net_total: Decimal, prior_net_total: Decimal | None
) -> tuple[Decimal | None, bool]:
    """Return variance percentage vs prior regular run and whether variance_note is mandatory."""
    if prior_net_total is None or prior_net_total <= ZERO:
        return None, False
    pct = ((current_net_total - prior_net_total) / prior_net_total * Decimal("100")).quantize(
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


async def create_salary_component(
    session: AsyncSession, caller: CallerIdentity, payload: SalaryComponentCreate
) -> HrSalaryComponents:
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


async def create_salary_structure(
    session: AsyncSession, caller: CallerIdentity, payload: SalaryStructureCreate
) -> HrSalaryStructures:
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


async def assign_employee_salary(
    session: AsyncSession, caller: CallerIdentity, payload: EmployeeSalaryAssignRequest
) -> HrEmployeeSalaries:
    """Assign effective-dated compensation with SoD and non-negative validation (HR-FSD-023)."""
    if payload.approved_by_user_id == caller.user_id:
        raise ForbiddenError(
            "Segregation of duties: creator cannot self-approve employee salary assignment.",
            code="SOD_VIOLATION",
        )

    emp = (
        await session.execute(
            select(HrEmployees).where(
                HrEmployees.employee_id == payload.employee_id,
                HrEmployees.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if emp is None:
        raise NotFoundError("Employee")

    prior_active = (
        await session.execute(
            select(HrEmployeeSalaries).where(
                HrEmployeeSalaries.employee_id == payload.employee_id,
                HrEmployeeSalaries.valid_until.is_(None),
            )
        )
    ).scalar_one_or_none()
    if prior_active is not None:
        close_date = payload.valid_from - timedelta(days=1)
        prior_active.valid_until = (
            close_date if close_date >= prior_active.valid_from else payload.valid_from
        )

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


async def _load_active_statutory_map(
    session: AsyncSession, company_id: UUID, as_of: date, state_code: str
) -> dict[str, dict[str, Any]]:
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
    session: AsyncSession, employee_id: UUID
) -> Decimal:
    inbox_rows = (
        await session.execute(
            select(HrInboxEvent).where(HrInboxEvent.event_type == "ExpenseApproved")
        )
    ).scalars().all()
    total = ZERO
    target_emp = str(employee_id)
    for row in inbox_rows:
        data = row.payload or {}
        if data.get("employee_id") == target_emp and data.get("reimbursement_route") == "PAYROLL":
            total += Decimal(str(data.get("approved_amount", "0.00")))
    return total.quantize(TWO_DP, rounding=ROUND_HALF_UP)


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


async def execute_payroll_run(
    session: AsyncSession, caller: CallerIdentity, payload: PayrollRunExecuteRequest
) -> PayrollRunOut:
    """Calculate payroll run per company/period with statutory snapshot & variance check."""
    period = (
        await session.execute(
            select(HrPayrollPeriods).where(
                HrPayrollPeriods.payroll_period_id == payload.payroll_period_id,
                HrPayrollPeriods.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if period is None:
        raise NotFoundError("Payroll period")
    if period.period_status == "LOCKED":
        raise ConflictError("Payroll period is already LOCKED.")

    if payload.run_type == "REGULAR":
        dup_regular = (
            await session.execute(
                select(HrPayrollRuns.payroll_run_id).where(
                    HrPayrollRuns.payroll_period_id == payload.payroll_period_id,
                    HrPayrollRuns.run_type == "REGULAR",
                    HrPayrollRuns.run_status != "CANCELLED",
                )
            )
        ).scalar_one_or_none()
        if dup_regular is not None:
            raise ConflictError("A non-cancelled REGULAR payroll run already exists for this period.")

    if payload.require_attendance_locked:
        locked_att = (
            await session.execute(
                select(HrAttendancePeriods.attendance_period_id).where(
                    HrAttendancePeriods.company_id == caller.company_id,
                    HrAttendancePeriods.period_start <= period.period_start,
                    HrAttendancePeriods.period_end >= period.period_end,
                    HrAttendancePeriods.locked_at.is_not(None),
                )
            )
        ).scalar_one_or_none()
        if locked_att is None:
            raise ConflictError(
                "Attendance period must be locked prior to payroll calculation.",
                code="ATTENDANCE_NOT_LOCKED",
            )

    emp_stmt = select(HrEmployees).where(
        HrEmployees.company_id == caller.company_id,
        HrEmployees.employee_status.in_(("ACTIVE", "ON_NOTICE")),
    )
    if payload.employee_ids:
        emp_stmt = emp_stmt.where(HrEmployees.employee_id.in_(payload.employee_ids))
    employees = (await session.execute(emp_stmt)).scalars().all()

    run = HrPayrollRuns(
        payroll_period_id=period.payroll_period_id,
        run_type=payload.run_type,
        prepared_by_user_id=caller.user_id,
        currency_code=payload.currency_code.upper(),
        run_status="CALCULATED",
        created_by_user_id=caller.user_id,
    )
    session.add(run)
    await session.flush()

    statutory_rules = await _load_active_statutory_map(
        session, caller.company_id, period.period_end, payload.state_code
    )
    total_days = (period.period_end - period.period_start).days + 1
    comp_cache: dict[str, UUID] = {}
    gross_sum = ZERO
    net_sum = ZERO
    calc_errors: list[dict[str, Any]] = []

    for emp in employees:
        salary = (
            await session.execute(
                select(HrEmployeeSalaries)
                .where(
                    HrEmployeeSalaries.employee_id == emp.employee_id,
                    HrEmployeeSalaries.valid_from <= period.period_end,
                    (HrEmployeeSalaries.valid_until.is_(None))
                    | (HrEmployeeSalaries.valid_until >= period.period_start),
                )
                .order_by(HrEmployeeSalaries.valid_from.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if salary is None:
            calc_errors.append(
                {
                    "employee_id": str(emp.employee_id),
                    "employee_number": emp.employee_number,
                    "error": "MISSING_SALARY_STRUCTURE",
                }
            )
            continue

        lop_days = await _sum_approved_lop_days(
            session, emp.employee_id, period.period_start, period.period_end
        )
        reimbursement = await _sum_pending_fms_reimbursements(session, emp.employee_id)
        full_gross, prorated_gross, paid_days = compute_prorated_gross(
            annual_ctc=salary.annual_ctc,
            total_period_days=total_days,
            lop_days=lop_days,
        )
        basic_monthly = (prorated_gross * BASIC_SHARE_OF_CTC).quantize(TWO_DP, rounding=ROUND_HALF_UP)

        pf_amt, pf_basis = calculate_pf(basic_monthly, statutory_rules.get("PF"))
        esi_amt, esi_basis = calculate_esi(full_gross, prorated_gross, statutory_rules.get("ESI"))
        pt_amt, pt_basis = calculate_professional_tax(
            prorated_gross,
            state_code=payload.state_code,
            month=period.period_end.month,
            rule_json=statutory_rules.get("PT"),
        )
        tds_amt, tds_basis = calculate_monthly_tds(salary.annual_ctc, statutory_rules.get("TDS"))
        lwf_amt, lwf_basis = calculate_lwf(prorated_gross, statutory_rules.get("LWF"))

        total_deductions = pf_amt + esi_amt + pt_amt + tds_amt + lwf_amt
        emp_gross = (prorated_gross + reimbursement).quantize(TWO_DP, rounding=ROUND_HALF_UP)
        net_pay = max(emp_gross - total_deductions, ZERO).quantize(TWO_DP, rounding=ROUND_HALF_UP)

        res_row = HrPayrollResults(
            payroll_run_id=run.payroll_run_id,
            employee_id=emp.employee_id,
            paid_days=paid_days,
            lop_days=lop_days,
            gross_pay=emp_gross,
            total_deductions=total_deductions,
            net_pay=net_pay,
            currency_code=run.currency_code,
        )
        session.add(res_row)
        await session.flush()

        line_specs = [
            ("GROSS_PAY", "EARNING", 1, prorated_gross, {"annual_ctc_basis": "prorated"}),
            ("PF_EE", "DEDUCTION", 10, pf_amt, pf_basis),
            ("ESI_EE", "DEDUCTION", 11, esi_amt, esi_basis),
            ("PT", "DEDUCTION", 12, pt_amt, pt_basis),
            ("TDS", "DEDUCTION", 13, tds_amt, tds_basis),
            ("LWF", "DEDUCTION", 14, lwf_amt, lwf_basis),
        ]
        if reimbursement > ZERO:
            line_specs.append(
                ("FMS_REIMB", "REIMBURSEMENT", 5, reimbursement, {"source": "ExpenseApproved"})
            )
        for code, c_type, order, amt, basis in line_specs:
            if amt <= ZERO and code != "GROSS_PAY":
                continue
            comp_id = await _ensure_stat_component(
                session,
                company_id=caller.company_id,
                user_id=caller.user_id,
                cache=comp_cache,
                code=code,
                comp_type=c_type,
                order=order,
            )
            session.add(
                HrPayrollResultLines(
                    payroll_result_id=res_row.payroll_result_id,
                    component_id=comp_id,
                    amount=amt,
                    calculation_basis=basis,
                )
            )

        gross_sum += emp_gross
        net_sum += net_pay

    run.gross_total = gross_sum.quantize(TWO_DP, rounding=ROUND_HALF_UP)
    run.net_total = net_sum.quantize(TWO_DP, rounding=ROUND_HALF_UP)
    period.period_status = "PROCESSING"

    prior_net = (
        await session.execute(
            select(HrPayrollRuns.net_total)
            .join(HrPayrollPeriods, HrPayrollPeriods.payroll_period_id == HrPayrollRuns.payroll_period_id)
            .where(
                HrPayrollPeriods.company_id == caller.company_id,
                HrPayrollRuns.run_type == "REGULAR",
                HrPayrollRuns.run_status == "FINALISED",
                HrPayrollRuns.payroll_run_id != run.payroll_run_id,
            )
            .order_by(HrPayrollRuns.finalised_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    variance_pct, note_required = compute_variance_pct(run.net_total, prior_net)

    await session.commit()
    await session.refresh(run)
    return PayrollRunOut(
        payroll_run_id=run.payroll_run_id,
        payroll_period_id=run.payroll_period_id,
        run_type=run.run_type,
        prepared_by_user_id=run.prepared_by_user_id,
        submitted_at=run.submitted_at,
        variance_note=run.variance_note,
        finalised_by_user_id=run.finalised_by_user_id,
        finalised_at=run.finalised_at,
        gross_total=run.gross_total,
        net_total=run.net_total,
        currency_code=run.currency_code,
        run_status=run.run_status,
        variance_pct=variance_pct,
        variance_note_required=note_required,
        calculation_errors=calc_errors,
    )


async def submit_payroll_run(
    session: AsyncSession,
    caller: CallerIdentity,
    payroll_run_id: UUID,
    payload: PayrollSubmitRequest,
) -> PayrollRunOut:
    """Submit a calculated run for finalisation; requires variance_note when > 10%."""
    run = (
        await session.execute(
            select(HrPayrollRuns).where(HrPayrollRuns.payroll_run_id == payroll_run_id)
        )
    ).scalar_one_or_none()
    if run is None:
        raise NotFoundError("Payroll run")
    period = (
        await session.execute(
            select(HrPayrollPeriods).where(
                HrPayrollPeriods.payroll_period_id == run.payroll_period_id,
                HrPayrollPeriods.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if period is None:
        raise NotFoundError("Payroll period")
    if run.run_status != "CALCULATED":
        raise ConflictError("Only CALCULATED payroll runs can be submitted.")

    prior_net = (
        await session.execute(
            select(HrPayrollRuns.net_total)
            .join(HrPayrollPeriods, HrPayrollPeriods.payroll_period_id == HrPayrollRuns.payroll_period_id)
            .where(
                HrPayrollPeriods.company_id == caller.company_id,
                HrPayrollRuns.run_type == "REGULAR",
                HrPayrollRuns.run_status == "FINALISED",
            )
            .order_by(HrPayrollRuns.finalised_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    variance_pct, note_required = compute_variance_pct(run.net_total or ZERO, prior_net)
    if note_required and not (payload.variance_note and payload.variance_note.strip()):
        raise ValidationAppError(
            f"Variance ({variance_pct}%) exceeds {VARIANCE_NOTE_THRESHOLD_PCT}%; variance_note is required."
        )

    run.variance_note = payload.variance_note
    run.submitted_at = datetime.now(timezone.utc)
    run.run_status = "SUBMITTED"
    enqueue_outbox_event(
        session,
        aggregate_type="PAYROLL_RUN",
        aggregate_id=run.payroll_run_id,
        event_type="PayrollSubmitted",
        payload={
            "payroll_run_id": run.payroll_run_id,
            "payroll_period_id": run.payroll_period_id,
            "run_type": run.run_type,
        },
    )
    await session.commit()
    await session.refresh(run)
    return PayrollRunOut(
        payroll_run_id=run.payroll_run_id,
        payroll_period_id=run.payroll_period_id,
        run_type=run.run_type,
        prepared_by_user_id=run.prepared_by_user_id,
        submitted_at=run.submitted_at,
        variance_note=run.variance_note,
        finalised_by_user_id=run.finalised_by_user_id,
        finalised_at=run.finalised_at,
        gross_total=run.gross_total,
        net_total=run.net_total,
        currency_code=run.currency_code,
        run_status=run.run_status,
        variance_pct=variance_pct,
        variance_note_required=note_required,
    )


async def finalise_payroll_run(
    session: AsyncSession, caller: CallerIdentity, payroll_run_id: UUID
) -> PayrollRunOut:
    """Finalise payroll (SoD + MFA), publish payslips, lock period & emit PayrollFinalised."""
    run = (
        await session.execute(
            select(HrPayrollRuns).where(HrPayrollRuns.payroll_run_id == payroll_run_id)
        )
    ).scalar_one_or_none()
    if run is None:
        raise NotFoundError("Payroll run")
    period = (
        await session.execute(
            select(HrPayrollPeriods).where(
                HrPayrollPeriods.payroll_period_id == run.payroll_period_id,
                HrPayrollPeriods.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if period is None:
        raise NotFoundError("Payroll period")
    if run.run_status != "SUBMITTED":
        raise ConflictError("Only SUBMITTED payroll runs can be finalised.")

    assert_finaliser_allowed(caller=caller, prepared_by_user_id=run.prepared_by_user_id)

    now = datetime.now(timezone.utc)
    results = (
        await session.execute(
            select(HrPayrollResults).where(HrPayrollResults.payroll_run_id == run.payroll_run_id)
        )
    ).scalars().all()
    for res_row in results:
        session.add(
            HrPayslips(
                payroll_result_id=res_row.payroll_result_id,
                document_id=uuid4(),
                published_at=now,
            )
        )
        if run.run_type == "FNF":
            seps = (
                await session.execute(
                    select(HrSeparations).where(
                        HrSeparations.employee_id == res_row.employee_id,
                        HrSeparations.fnf_status == "PENDING",
                    )
                )
            ).scalars().all()
            for sep in seps:
                sep.fnf_status = "CALCULATED"

    run.finalised_by_user_id = caller.user_id
    run.finalised_at = now
    run.run_status = "FINALISED"
    if run.run_type == "REGULAR":
        period.period_status = "LOCKED"

    enqueue_outbox_event(
        session,
        aggregate_type="PAYROLL_RUN",
        aggregate_id=run.payroll_run_id,
        event_type="PayrollFinalised",
        payload={
            "payroll_run_id": run.payroll_run_id,
            "payroll_period_id": run.payroll_period_id,
            "company_id": caller.company_id,
            "run_type": run.run_type,
        },
    )
    enqueue_outbox_event(
        session,
        aggregate_type="PAYROLL_RUN",
        aggregate_id=run.payroll_run_id,
        event_type="PayslipPublished",
        payload={
            "payroll_run_id": run.payroll_run_id,
            "payslip_count": len(results),
            "pay_date": period.pay_date.isoformat(),
        },
    )

    await session.commit()
    await session.refresh(run)
    return PayrollRunOut(
        payroll_run_id=run.payroll_run_id,
        payroll_period_id=run.payroll_period_id,
        run_type=run.run_type,
        prepared_by_user_id=run.prepared_by_user_id,
        submitted_at=run.submitted_at,
        variance_note=run.variance_note,
        finalised_by_user_id=run.finalised_by_user_id,
        finalised_at=run.finalised_at,
        gross_total=run.gross_total,
        net_total=run.net_total,
        currency_code=run.currency_code,
        run_status=run.run_status,
    )


async def get_run_results_for_fms(
    session: AsyncSession, caller: CallerIdentity, payroll_run_id: UUID
) -> list[PayrollResultFmsLineOut]:
    """Return net-pay lines and tokenised bank references for BTP FMS disbursement (Flow #19)."""
    run = (
        await session.execute(
            select(HrPayrollRuns)
            .join(HrPayrollPeriods, HrPayrollPeriods.payroll_period_id == HrPayrollRuns.payroll_period_id)
            .where(
                HrPayrollRuns.payroll_run_id == payroll_run_id,
                HrPayrollPeriods.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if run is None:
        raise NotFoundError("Payroll run")

    rows = (
        await session.execute(
            select(HrPayrollResults).where(HrPayrollResults.payroll_run_id == payroll_run_id)
        )
    ).scalars().all()
    items: list[PayrollResultFmsLineOut] = []
    for r in rows:
        bank = (
            await session.execute(
                select(HrEmployeeBankAccounts)
                .where(
                    HrEmployeeBankAccounts.employee_id == r.employee_id,
                    HrEmployeeBankAccounts.is_primary.is_(True),
                    HrEmployeeBankAccounts.valid_until.is_(None),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        items.append(
            PayrollResultFmsLineOut(
                payroll_result_id=r.payroll_result_id,
                employee_id=r.employee_id,
                paid_days=r.paid_days,
                lop_days=r.lop_days,
                gross_pay=r.gross_pay,
                total_deductions=r.total_deductions,
                net_pay=r.net_pay,
                currency_code=r.currency_code,
                account_token=bank.account_token if bank else None,
                account_last4=bank.account_last4 if bank else None,
                ifsc_code=bank.ifsc_code if bank else None,
            )
        )
    return items


async def list_branch_payroll_results(
    session: AsyncSession, company_id: UUID, branch_id: UUID
) -> list[dict[str, Any]]:
    """Return latest branch payroll result summaries (RESTRICTED_PAYROLL caller checked via PDP)."""
    stmt = (
        select(HrPayrollResults)
        .join(HrPayrollRuns, HrPayrollRuns.payroll_run_id == HrPayrollResults.payroll_run_id)
        .join(HrPayrollPeriods, HrPayrollPeriods.payroll_period_id == HrPayrollRuns.payroll_period_id)
        .join(
            HrEmployeeAssignments,
            (HrEmployeeAssignments.employee_id == HrPayrollResults.employee_id)
            & (HrEmployeeAssignments.is_primary.is_(True))
            & (HrEmployeeAssignments.valid_until.is_(None)),
        )
        .where(
            HrPayrollPeriods.company_id == company_id,
            HrEmployeeAssignments.branch_id == branch_id,
        )
    )
    rows = (await session.execute(stmt)).scalars().all()
    return [
        {
            "payroll_result_id": str(r.payroll_result_id),
            "employee_id": str(r.employee_id),
            "net_pay": str(r.net_pay),
            "currency_code": r.currency_code,
        }
        for r in rows
    ]


async def list_my_payslips(session: AsyncSession, caller: CallerIdentity) -> list[HrPayslips]:
    """List published payslips belonging strictly to the signed-in caller."""
    if caller.employee_id is None:
        return []
    stmt = (
        select(HrPayslips)
        .join(HrPayrollResults, HrPayrollResults.payroll_result_id == HrPayslips.payroll_result_id)
        .where(HrPayrollResults.employee_id == caller.employee_id)
        .order_by(HrPayslips.published_at.desc())
    )
    return list((await session.execute(stmt)).scalars().all())


async def create_payroll_export(
    session: AsyncSession,
    caller: CallerIdentity,
    payroll_run_id: UUID,
    payload: PayrollExportCreate,
) -> HrPayrollExports:
    """Record SHA-256 manual bank/journal/statutory export fallback (HR-FR-034)."""
    run = (
        await session.execute(
            select(HrPayrollRuns)
            .join(HrPayrollPeriods, HrPayrollPeriods.payroll_period_id == HrPayrollRuns.payroll_period_id)
            .where(
                HrPayrollRuns.payroll_run_id == payroll_run_id,
                HrPayrollPeriods.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if run is None:
        raise NotFoundError("Payroll run")

    digest = hashlib.sha256(payload.content_digest_input.encode("utf-8")).hexdigest()
    exp = HrPayrollExports(
        payroll_run_id=payroll_run_id,
        export_type=payload.export_type,
        document_id=payload.document_id,
        checksum_sha256=digest,
        exported_by_user_id=caller.user_id,
        exported_at=datetime.now(timezone.utc),
    )
    session.add(exp)
    await session.commit()
    await session.refresh(exp)
    return exp


async def ingest_fms_event(
    session: AsyncSession, payload: FmsEventIngestRequest
) -> dict[str, Any]:
    """Idempotently consume SalaryPaymentCompleted & ExpenseApproved from BTP FMS (Flow #20)."""
    dup = (
        await session.execute(
            select(HrInboxEvent.message_id).where(HrInboxEvent.message_id == payload.message_id)
        )
    ).scalar_one_or_none()
    if dup is not None:
        return {"status": "DUPLICATE_IGNORED", "message_id": payload.message_id}

    session.add(
        HrInboxEvent(
            message_id=payload.message_id,
            event_type=payload.event_type,
            source_system="BTP_FMS",
            correlation_id=payload.correlation_id,
            payload=payload.payload,
        )
    )

    if payload.event_type == "SalaryPaymentCompleted":
        run_id_raw = payload.payload.get("payroll_run_id")
        if run_id_raw:
            run_uuid = UUID(str(run_id_raw))
            results = (
                await session.execute(
                    select(HrPayrollResults).where(HrPayrollResults.payroll_run_id == run_uuid)
                )
            ).scalars().all()
            for r in results:
                seps = (
                    await session.execute(
                        select(HrSeparations).where(
                            HrSeparations.employee_id == r.employee_id,
                            HrSeparations.fnf_status == "CALCULATED",
                        )
                    )
                ).scalars().all()
                for sep in seps:
                    sep.fnf_status = "PAID"
                    if sep.separation_status == "CLEARED":
                        sep.separation_status = "CLOSED"
            enqueue_outbox_event(
                session,
                aggregate_type="PAYROLL_RUN",
                aggregate_id=run_uuid,
                event_type="PayslipPaymentNotified",
                payload={"payroll_run_id": run_uuid, "status": "PAID"},
            )

    await session.commit()
    return {"status": "PROCESSED", "message_id": payload.message_id, "event_type": payload.event_type}


async def get_fms_boundary_projections(
    session: AsyncSession, caller: CallerIdentity, *, branch_id: UUID | None = None
) -> list[FmsBoundaryEmployeeProjectionOut]:
    """Supply employee, manager, bank-token & AFO projections to BTP FMS (HR-FR-035..036)."""
    effective_branch = branch_id
    if "ASSOCIATE_FINANCE_OFFICER" in caller.roles or "BRANCH_MANAGER" in caller.roles:
        if caller.assigned_branch_ids:
            effective_branch = caller.assigned_branch_ids[0]

    stmt = (
        select(HrEmployees, HrEmployeeAssignments)
        .join(
            HrEmployeeAssignments,
            (HrEmployeeAssignments.employee_id == HrEmployees.employee_id)
            & (HrEmployeeAssignments.is_primary.is_(True))
            & (HrEmployeeAssignments.valid_until.is_(None)),
        )
        .where(
            HrEmployees.company_id == caller.company_id,
            HrEmployees.employee_status.in_(("ACTIVE", "ON_NOTICE")),
        )
    )
    if effective_branch is not None:
        stmt = stmt.where(HrEmployeeAssignments.branch_id == effective_branch)

    pairs = (await session.execute(stmt)).all()
    projections: list[FmsBoundaryEmployeeProjectionOut] = []
    for emp, assignment in pairs:
        line = (
            await session.execute(
                select(HrReportingLines)
                .where(
                    HrReportingLines.employee_id == emp.employee_id,
                    HrReportingLines.line_type == "SOLID",
                    HrReportingLines.valid_until.is_(None),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        bank = (
            await session.execute(
                select(HrEmployeeBankAccounts)
                .where(
                    HrEmployeeBankAccounts.employee_id == emp.employee_id,
                    HrEmployeeBankAccounts.is_primary.is_(True),
                    HrEmployeeBankAccounts.valid_until.is_(None),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        projections.append(
            FmsBoundaryEmployeeProjectionOut(
                employee_id=emp.employee_id,
                employee_number=emp.employee_number,
                branch_id=assignment.branch_id,
                solid_manager_employee_id=line.manager_employee_id if line else None,
                account_token=bank.account_token if bank else None,
                account_last4=bank.account_last4 if bank else None,
                ifsc_code=bank.ifsc_code if bank else None,
                is_associate_finance_officer="ASSOCIATE_FINANCE_OFFICER" in caller.roles,
            )
        )
    return projections
