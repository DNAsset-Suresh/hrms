"""Submodule B1.3 — Payroll Execution, Submission Variance Gate & SoD Finalisation."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, date, datetime
from decimal import ROUND_HALF_UP
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import ConnectorBundle, NotificationMessage
from app.connectors.registry import get_connectors
from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.core.logging import get_correlation_id, get_logger
from app.models.h2_employees import HrEmployees
from app.models.h5_attendance import HrAttendancePeriods
from app.models.h7_payroll import HrPayrollPeriods, HrPayrollRuns
from app.pdp.rls import apply_caller_rls_context
from app.schemas.payroll import PayrollRunExecuteRequest, PayrollRunOut, PayrollSubmitRequest
from app.services.outbox import enqueue_outbox_event
from app.services.payroll.calculator import (
    VARIANCE_NOTE_THRESHOLD_PCT,
    EmployeeCalcContext,
    calculate_single_employee_result,
    compute_variance_pct,
    fetch_prior_finalised_net,
    load_active_statutory_map,
    load_run_and_period,
)
from app.services.payroll.payslip_pdf import publish_payslips_for_run
from app.services.statutory import TWO_DP, ZERO

logger = get_logger(__name__)

FINALISE_DISALLOWED_ROLES = frozenset({"HR_ADMIN", "BRANCH_MANAGER", "ASSOCIATE_FINANCE_OFFICER"})
FINALISE_ALLOWED_ROLES = frozenset({"FINANCIAL_ADMIN", "CFO"})


# @nist ac-3 "Segregation of duties, FinAdmin/CFO restriction & MFA step-up for payroll finalisation"
def assert_finaliser_allowed(*, caller: CallerIdentity, prepared_by_user_id: UUID) -> None:
    """Enforce HR-FR-033 SoD, Financial Admin/CFO restriction, and MFA step-up."""
    roles = set(caller.roles)
    if (roles & FINALISE_DISALLOWED_ROLES) and not (roles & FINALISE_ALLOWED_ROLES):
        raise ForbiddenError(
            "HR Admin, Branch Manager, and Associate Finance Officer cannot finalise payroll.",
            code="SOD_VIOLATION",
        )
    if not (roles & FINALISE_ALLOWED_ROLES):
        raise ForbiddenError(
            "Only Financial Administrator or CFO can finalise payroll.",
            code="RESTRICTED_CLASS",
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


def _to_run_out(
    run: HrPayrollRuns,
    *,
    variance_pct: Any = None,
    variance_note_required: bool = False,
    calculation_errors: list[dict[str, Any]] | None = None,
) -> PayrollRunOut:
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
        variance_note_required=variance_note_required,
        calculation_errors=calculation_errors or [],
    )


async def _validate_run_preconditions(
    session: AsyncSession, caller: CallerIdentity, payload: PayrollRunExecuteRequest
) -> HrPayrollPeriods:
    period_stmt = select(HrPayrollPeriods).where(
        HrPayrollPeriods.payroll_period_id == payload.payroll_period_id,
        HrPayrollPeriods.company_id == caller.company_id,
    )
    if isinstance(session, AsyncSession):
        period_stmt = period_stmt.with_for_update()
    period = (await session.execute(period_stmt)).scalar_one_or_none()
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
    return period


async def _load_eligible_employees(
    session: AsyncSession, caller: CallerIdentity, employee_ids: Sequence[UUID] | None
) -> Sequence[HrEmployees]:
    stmt = select(HrEmployees).where(
        HrEmployees.company_id == caller.company_id,
        HrEmployees.employee_status.in_(("ACTIVE", "ON_NOTICE")),
    )
    if employee_ids:
        stmt = stmt.where(HrEmployees.employee_id.in_(employee_ids))
    return (await session.execute(stmt)).scalars().all()


async def _process_run_employees(
    session: AsyncSession, employees: Sequence[HrEmployees], ctx: EmployeeCalcContext
) -> tuple[Any, Any, list[dict[str, Any]]]:
    gross_sum = ZERO
    net_sum = ZERO
    calc_errors: list[dict[str, Any]] = []
    for emp in employees:
        outcome = await calculate_single_employee_result(session, emp, ctx)
        if outcome is None:
            calc_errors.append({
                "employee_id": str(emp.employee_id),
                "employee_number": emp.employee_number,
                "error": "MISSING_SALARY_STRUCTURE",
            })
            continue
        gross_sum += outcome[0]
        net_sum += outcome[1]
    return gross_sum, net_sum, calc_errors


async def execute_payroll_run(
    session: AsyncSession, caller: CallerIdentity, payload: PayrollRunExecuteRequest
) -> PayrollRunOut:
    """Calculate payroll run per company/period with statutory snapshot & variance check."""
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    period = await _validate_run_preconditions(session, caller, payload)
    employees = await _load_eligible_employees(session, caller, payload.employee_ids)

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

    ctx = EmployeeCalcContext(
        caller=caller,
        run=run,
        period=period,
        total_days=(period.period_end - period.period_start).days + 1,
        state_code=payload.state_code,
        statutory_rules=await load_active_statutory_map(
            session, caller.company_id, period.period_end, payload.state_code
        ),
        comp_cache={},
    )
    gross_sum, net_sum, calc_errors = await _process_run_employees(session, employees, ctx)
    run.gross_total = gross_sum.quantize(TWO_DP, rounding=ROUND_HALF_UP)
    run.net_total = net_sum.quantize(TWO_DP, rounding=ROUND_HALF_UP)
    period.period_status = "PROCESSING"

    prior_net = await fetch_prior_finalised_net(session, caller.company_id, exclude_run_id=run.payroll_run_id)
    variance_pct, note_required = compute_variance_pct(run.net_total, prior_net)
    await session.commit()
    await session.refresh(run)
    return _to_run_out(
        run,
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
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    run, _ = await load_run_and_period(session, caller.company_id, payroll_run_id, lock_run=True)
    if run.run_status != "CALCULATED":
        raise ConflictError("Only CALCULATED payroll runs can be submitted.")

    prior_net = await fetch_prior_finalised_net(session, caller.company_id)
    variance_pct, note_required = compute_variance_pct(run.net_total or ZERO, prior_net)
    if note_required and not (payload.variance_note and payload.variance_note.strip()):
        raise ValidationAppError(
            f"Variance ({variance_pct}%) exceeds {VARIANCE_NOTE_THRESHOLD_PCT}%; variance_note is required."
        )

    run.variance_note = payload.variance_note
    run.submitted_at = datetime.now(UTC)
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
    return _to_run_out(run, variance_pct=variance_pct, variance_note_required=note_required)


# @nist au-2 "Audit & outbox finalisation events without exposing salary amounts"
def _enqueue_finalisation_events(
    session: AsyncSession,
    *,
    caller: CallerIdentity,
    run: HrPayrollRuns,
    pay_date: date,
    payslip_count: int,
) -> None:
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
            "payslip_count": payslip_count,
            "pay_date": pay_date.isoformat(),
        },
    )


async def _dispatch_payroll_connectors(
    *,
    connectors: ConnectorBundle | None,
    caller: CallerIdentity,
    run: HrPayrollRuns,
    pay_date: date,
    payslip_targets: list[tuple[UUID, UUID]],
) -> None:
    conn = connectors or get_connectors()
    corr_id = get_correlation_id()
    try:
        await conn.fms.notify_payroll_finalised(
            payroll_run_id=run.payroll_run_id,
            company_id=caller.company_id,
            correlation_id=corr_id,
        )
        await conn.shared_core.write_audit_event(
            actor_user_id=caller.user_id,
            action="PAYROLL_FINALISE",
            resource_type="PAYROLL_RUN",
            resource_id=str(run.payroll_run_id),
            correlation_id=corr_id,
        )
        for recipient_uid, payslip_id in payslip_targets:
            await conn.sales_notify.send_notification(
                NotificationMessage(
                    recipient_user_id=recipient_uid,
                    template_code="HR_PAYSLIP_PUBLISHED",
                    reference_type="PAYSLIP",
                    reference_id=str(payslip_id),
                    metadata={"payroll_run_id": str(run.payroll_run_id), "pay_date": pay_date.isoformat()},
                    correlation_id=corr_id,
                )
            )
    except Exception:
        logger.warning(
            "Connector dispatch failed after payroll finalisation (%s); outbox events remain queued.",
            run.payroll_run_id,
            exc_info=True,
        )


async def finalise_payroll_run(
    session: AsyncSession,
    caller: CallerIdentity,
    payroll_run_id: UUID,
    *,
    connectors: ConnectorBundle | None = None,
) -> PayrollRunOut:
    """Finalise payroll (SoD + MFA), publish payslips, lock period & emit PayrollFinalised."""
    if isinstance(session, AsyncSession):
        await apply_caller_rls_context(session, caller)
    run, period = await load_run_and_period(session, caller.company_id, payroll_run_id, lock_run=True)
    if run.run_status != "SUBMITTED":
        raise ConflictError("Only SUBMITTED payroll runs can be finalised.")

    assert_finaliser_allowed(caller=caller, prepared_by_user_id=run.prepared_by_user_id)
    now = datetime.now(UTC)
    payslip_count, payslip_targets = await publish_payslips_for_run(
        session, caller=caller, run=run, period=period, now=now
    )

    run.finalised_by_user_id = caller.user_id
    run.finalised_at = now
    run.run_status = "FINALISED"
    if run.run_type == "REGULAR":
        period.period_status = "LOCKED"

    _enqueue_finalisation_events(
        session, caller=caller, run=run, pay_date=period.pay_date, payslip_count=payslip_count
    )
    await session.commit()
    await session.refresh(run)
    await _dispatch_payroll_connectors(
        connectors=connectors,
        caller=caller,
        run=run,
        pay_date=period.pay_date,
        payslip_targets=payslip_targets,
    )
    return _to_run_out(run)
