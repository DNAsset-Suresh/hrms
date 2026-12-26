"""Submodule B1.4 — FMS Disbursement Handoff, Payslips, Manual Exports & Boundary Projections."""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ValidationAppError
from app.models.h1_org import HrReportingLines
from app.models.h2_employees import (
    HrEmployeeAssignments,
    HrEmployeeBankAccounts,
    HrEmployees,
)
from app.models.h4_lifecycle import HrSeparations
from app.models.h7_payroll import (
    HrPayrollExports,
    HrPayrollPeriods,
    HrPayrollResults,
    HrPayrollRuns,
    HrPayslips,
)
from app.models.outbox import HrInboxEvent
from app.schemas.payroll import (
    FmsBoundaryEmployeeProjectionOut,
    FmsEventIngestRequest,
    PayrollExportCreate,
    PayrollResultFmsLineOut,
)
from app.services.outbox import enqueue_outbox_event
from app.services.payroll.calculator import load_run_and_period


async def _load_primary_bank_account(
    session: AsyncSession, employee_id: UUID
) -> HrEmployeeBankAccounts | None:
    return (
        await session.execute(
            select(HrEmployeeBankAccounts)
            .where(
                HrEmployeeBankAccounts.employee_id == employee_id,
                HrEmployeeBankAccounts.is_primary.is_(True),
                HrEmployeeBankAccounts.valid_until.is_(None),
            )
            .limit(1)
        )
    ).scalar_one_or_none()


async def _load_solid_manager_id(session: AsyncSession, employee_id: UUID) -> UUID | None:
    line = (
        await session.execute(
            select(HrReportingLines)
            .where(
                HrReportingLines.employee_id == employee_id,
                HrReportingLines.line_type == "SOLID",
                HrReportingLines.valid_until.is_(None),
            )
            .limit(1)
        )
    ).scalar_one_or_none()
    return line.manager_employee_id if line else None


async def get_run_results_for_fms(
    session: AsyncSession, caller: CallerIdentity, payroll_run_id: UUID
) -> list[PayrollResultFmsLineOut]:
    """Return net-pay lines and tokenised bank references for BTP FMS disbursement (Flow #19)."""
    await load_run_and_period(session, caller.company_id, payroll_run_id)
    rows = (
        await session.execute(select(HrPayrollResults).where(HrPayrollResults.payroll_run_id == payroll_run_id))
    ).scalars().all()
    items: list[PayrollResultFmsLineOut] = []
    for res in rows:
        bank = await _load_primary_bank_account(session, res.employee_id)
        items.append(
            PayrollResultFmsLineOut(
                payroll_result_id=res.payroll_result_id,
                employee_id=res.employee_id,
                paid_days=res.paid_days,
                lop_days=res.lop_days,
                gross_pay=res.gross_pay,
                total_deductions=res.total_deductions,
                net_pay=res.net_pay,
                currency_code=res.currency_code,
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
    await load_run_and_period(session, caller.company_id, payroll_run_id)
    digest = hashlib.sha256(payload.content_digest_input.encode("utf-8")).hexdigest()
    exp = HrPayrollExports(
        payroll_run_id=payroll_run_id,
        export_type=payload.export_type,
        document_id=payload.document_id,
        checksum_sha256=digest,
        exported_by_user_id=caller.user_id,
        exported_at=datetime.now(UTC),
    )
    session.add(exp)
    await session.commit()
    await session.refresh(exp)
    return exp


async def _apply_salary_payment_completed(session: AsyncSession, run_uuid: UUID) -> None:
    results = (
        await session.execute(select(HrPayrollResults).where(HrPayrollResults.payroll_run_id == run_uuid))
    ).scalars().all()
    for res in results:
        seps = (
            await session.execute(
                select(HrSeparations).where(
                    HrSeparations.employee_id == res.employee_id,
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


def _parse_event_uuid(raw: Any, *, field: str) -> UUID:
    try:
        return UUID(str(raw))
    except (TypeError, ValueError) as exc:
        raise ValidationAppError(f"Invalid UUID for '{field}' in FMS event payload.") from exc


async def ingest_fms_event(session: AsyncSession, payload: FmsEventIngestRequest) -> dict[str, Any]:
    """Idempotently consume SalaryPaymentCompleted & ExpenseApproved from BTP FMS (Flow #20)."""
    dup = (
        await session.execute(
            select(HrInboxEvent.message_id).where(HrInboxEvent.message_id == payload.message_id)
        )
    ).scalar_one_or_none()
    if dup is not None:
        return {"status": "DUPLICATE_IGNORED", "message_id": payload.message_id}

    run_uuid = (
        _parse_event_uuid(payload.payload["payroll_run_id"], field="payroll_run_id")
        if payload.event_type == "SalaryPaymentCompleted" and payload.payload.get("payroll_run_id")
        else None
    )

    session.add(
        HrInboxEvent(
            message_id=payload.message_id,
            event_type=payload.event_type,
            source_system="BTP_FMS",
            correlation_id=payload.correlation_id,
            payload=payload.payload,
        )
    )
    if run_uuid is not None:
        await _apply_salary_payment_completed(session, run_uuid)

    await session.commit()
    return {"status": "PROCESSED", "message_id": payload.message_id, "event_type": payload.event_type}


async def _build_fms_projection_item(
    session: AsyncSession,
    caller: CallerIdentity,
    emp: HrEmployees,
    assignment: HrEmployeeAssignments,
) -> FmsBoundaryEmployeeProjectionOut:
    manager_id = await _load_solid_manager_id(session, emp.employee_id)
    bank = await _load_primary_bank_account(session, emp.employee_id)
    return FmsBoundaryEmployeeProjectionOut(
        employee_id=emp.employee_id,
        employee_number=emp.employee_number,
        branch_id=assignment.branch_id,
        solid_manager_employee_id=manager_id,
        account_token=bank.account_token if bank else None,
        account_last4=bank.account_last4 if bank else None,
        ifsc_code=bank.ifsc_code if bank else None,
        is_associate_finance_officer="ASSOCIATE_FINANCE_OFFICER" in caller.roles,
    )


async def get_fms_boundary_projections(
    session: AsyncSession, caller: CallerIdentity, *, branch_id: UUID | None = None
) -> list[FmsBoundaryEmployeeProjectionOut]:
    """Supply employee, manager, bank-token & AFO projections to BTP FMS (HR-FR-035..036)."""
    effective_branch = branch_id
    if (
        ("ASSOCIATE_FINANCE_OFFICER" in caller.roles or "BRANCH_MANAGER" in caller.roles)
        and caller.assigned_branch_ids
    ):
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
    return [await _build_fms_projection_item(session, caller, emp, asgn) for emp, asgn in pairs]


async def get_company_payroll_run(
    session: AsyncSession, company_id: UUID, run_id: UUID
) -> HrPayrollRuns | None:
    """Return a payroll run only if its parent period belongs to caller's company."""
    stmt = (
        select(HrPayrollRuns)
        .join(HrPayrollPeriods, HrPayrollPeriods.payroll_period_id == HrPayrollRuns.payroll_period_id)
        .where(HrPayrollRuns.payroll_run_id == run_id, HrPayrollPeriods.company_id == company_id)
    )
    return (await session.execute(stmt)).scalar_one_or_none()
