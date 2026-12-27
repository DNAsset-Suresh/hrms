"""Submodule B6.2d — Projection materialisation & purpose-logged export jobs (Module H11)."""

from __future__ import annotations

import csv
import io
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any
from uuid import UUID

from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ForbiddenError
from app.core.logging import get_logger
from app.db.session import apply_rls_context
from app.models.h1_org import HrBranches, HrPositions
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h4_lifecycle import HrSeparations
from app.models.h5_attendance import HrAttendanceExceptions
from app.models.h6_leave import HrLeaveRequests
from app.models.h7_payroll import HrPayrollPeriods, HrPayrollResults, HrPayrollRuns
from app.models.h11_reporting import HrExportJobs, HrReportingProjection
from app.models.outbox import HrInboxEvent
from app.pdp.engine import ResourceContext, evaluate_policy, record_policy_decision
from app.schemas.reporting import (
    ExportJobCreate,
    ProjectionRefreshOut,
    ProjectionRefreshRequest,
)
from app.services.files import save_generated_document
from app.services.outbox import enqueue_outbox_event
from app.services.reporting.projections import (
    DEFAULT_EXPORT_TTL_HOURS,
    assert_dimensions_permitted_for_caller,
    assert_metric_allowed,
    filter_and_suppress_projections,
)

logger = get_logger(__name__)


async def _count_headcount_by_branch(
    session: AsyncSession, company_id: UUID
) -> list[tuple[UUID, int]]:
    stmt = (
        select(HrEmployeeAssignments.branch_id, func.count(HrEmployees.employee_id))
        .join(HrEmployees, HrEmployees.employee_id == HrEmployeeAssignments.employee_id)
        .where(
            HrEmployees.company_id == company_id,
            HrEmployees.employee_status.in_(("ACTIVE", "ON_NOTICE")),
            HrEmployeeAssignments.is_primary.is_(True),
            HrEmployeeAssignments.valid_until.is_(None),
        )
        .group_by(HrEmployeeAssignments.branch_id)
    )
    return [(r[0], int(r[1])) for r in (await session.execute(stmt)).all()]


async def _collect_workforce_counts(
    session: AsyncSession, company_id: UUID, from_date: date, to_date: date
) -> tuple[list[tuple[UUID, int]], int, int, int, int]:
    headcount_rows = await _count_headcount_by_branch(session, company_id)
    joiner_cnt = int(
        (
            await session.execute(
                select(func.count(HrEmployees.employee_id)).where(
                    HrEmployees.company_id == company_id,
                    HrEmployees.joining_date >= from_date,
                    HrEmployees.joining_date <= to_date,
                )
            )
        ).scalar_one()
    )
    leaver_cnt = int(
        (
            await session.execute(
                select(func.count(HrSeparations.separation_id))
                .join(HrEmployees, HrEmployees.employee_id == HrSeparations.employee_id)
                .where(
                    HrEmployees.company_id == company_id,
                    HrSeparations.last_working_day >= from_date,
                    HrSeparations.last_working_day <= to_date,
                )
            )
        ).scalar_one()
    )
    vacancy_cnt = int(
        (
            await session.execute(
                select(func.count(HrPositions.position_id)).where(
                    HrPositions.company_id == company_id,
                    HrPositions.position_status == "VACANT",
                )
            )
        ).scalar_one()
    )
    exc_cnt = int(
        (
            await session.execute(
                select(func.count(HrAttendanceExceptions.exception_id))
                .join(HrBranches, HrBranches.branch_id == HrAttendanceExceptions.branch_id)
                .where(HrBranches.company_id == company_id, HrAttendanceExceptions.review_status == "OPEN")
            )
        ).scalar_one()
    )
    return headcount_rows, joiner_cnt, leaver_cnt, vacancy_cnt, exc_cnt


async def _collect_leave_payroll_expenses(
    session: AsyncSession, company_id: UUID, from_date: date, to_date: date
) -> tuple[Decimal, Decimal, Decimal, int]:
    leave_days = Decimal(
        (
            await session.execute(
                select(func.coalesce(func.sum(HrLeaveRequests.days_requested), 0))
                .join(HrEmployees, HrEmployees.employee_id == HrLeaveRequests.employee_id)
                .where(
                    HrEmployees.company_id == company_id,
                    HrLeaveRequests.request_status == "APPROVED",
                    HrLeaveRequests.from_date <= to_date,
                    HrLeaveRequests.to_date >= from_date,
                )
            )
        ).scalar_one()
    )
    payroll_cost = Decimal(
        (
            await session.execute(
                select(func.coalesce(func.sum(HrPayrollResults.gross_pay), 0))
                .join(HrPayrollRuns, HrPayrollRuns.payroll_run_id == HrPayrollResults.payroll_run_id)
                .join(HrPayrollPeriods, HrPayrollPeriods.payroll_period_id == HrPayrollRuns.payroll_period_id)
                .where(
                    HrPayrollPeriods.company_id == company_id,
                    HrPayrollRuns.run_status == "FINALISED",
                    HrPayrollPeriods.period_end >= from_date,
                    HrPayrollPeriods.period_start <= to_date,
                )
            )
        ).scalar_one()
    )
    inbox_expenses = (
        await session.execute(select(HrInboxEvent).where(HrInboxEvent.event_type == "ExpenseApproved"))
    ).scalars().all()
    expense_total = Decimal("0.00")
    matched_expenses = 0
    for row in inbox_expenses:
        payload = row.payload or {}
        evt_company = payload.get("company_id")
        if evt_company is not None and str(evt_company) != str(company_id):
            continue
        matched_expenses += 1
        try:
            expense_total += Decimal(str(payload.get("approved_amount", "0.00")))
        except (InvalidOperation, TypeError, ValueError) as exc:
            logger.warning("Skipping malformed ExpenseApproved amount (%s): %s", row.message_id, exc)
            continue
    return leave_days, payroll_cost, expense_total, matched_expenses


def _build_projection_rows(
    company_id: UUID,
    period_date: date,
    now: datetime,
    headcount_rows: list[tuple[UUID, int]],
    summary_values: dict[str, tuple[int, Decimal]],
) -> list[HrReportingProjection]:
    rows: list[HrReportingProjection] = [
        HrReportingProjection(
            metric_code="HEADCOUNT",
            period_date=period_date,
            company_id=company_id,
            branch_id=branch_id,
            group_size=cnt,
            metric_value=Decimal(cnt),
            refreshed_at=now,
        )
        for branch_id, cnt in headcount_rows
    ]
    for m_code, (grp_size, m_val) in summary_values.items():
        rows.append(
            HrReportingProjection(
                metric_code=m_code,
                period_date=period_date,
                company_id=company_id,
                group_size=grp_size,
                metric_value=m_val,
                refreshed_at=now,
            )
        )
    return rows


async def refresh_reporting_projections(
    session: AsyncSession, caller: CallerIdentity, payload: ProjectionRefreshRequest
) -> ProjectionRefreshOut:
    """Materialise company & branch reporting slices across H1-H9 into hr_reporting_projection."""
    if isinstance(session, AsyncSession):
        await apply_rls_context(session, company_id=caller.company_id, branch_ids=["*"])
    period_date = payload.as_of_date or payload.to_date
    now = datetime.now(UTC)

    headcount_rows, joiner_cnt, leaver_cnt, vacancy_cnt, exc_cnt = await _collect_workforce_counts(
        session, caller.company_id, payload.from_date, payload.to_date
    )
    leave_days, payroll_cost, expense_total, exp_rows = await _collect_leave_payroll_expenses(
        session, caller.company_id, payload.from_date, payload.to_date
    )
    total_hc = sum((cnt for _, cnt in headcount_rows), 0)
    summary_values = {
        "JOINERS": (total_hc, Decimal(joiner_cnt)),
        "LEAVERS": (total_hc, Decimal(leaver_cnt)),
        "VACANCIES": (total_hc, Decimal(vacancy_cnt)),
        "ATTENDANCE_EXCEPTIONS": (total_hc, Decimal(exc_cnt)),
        "LEAVE_UTILISATION": (total_hc, leave_days),
        "PAYROLL_COST": (total_hc, payroll_cost),
        "EXPENSE_TOTAL": (max(exp_rows, total_hc), expense_total),
    }
    rows_to_add = _build_projection_rows(caller.company_id, period_date, now, headcount_rows, summary_values)
    await session.execute(
        delete(HrReportingProjection).where(
            HrReportingProjection.company_id == caller.company_id,
            HrReportingProjection.period_date == period_date,
        )
    )
    for row in rows_to_add:
        session.add(row)
    await session.commit()
    return ProjectionRefreshOut(
        period_date=period_date,
        rows_written=len(rows_to_add),
        metrics_refreshed=sorted({r.metric_code for r in rows_to_add}),
    )


async def _authorize_unmasked_export(
    session: AsyncSession, caller: CallerIdentity, purpose: str
) -> None:
    res = ResourceContext(
        resource_type="HR_EXPORT",
        company_id=caller.company_id,
        sensitivity_class="CONFIDENTIAL",
    )
    verdict = evaluate_policy(caller, res, "report.export.unmasked", channel="API", purpose=purpose)
    await record_policy_decision(
        session,
        caller=caller,
        resource=res,
        action="report.export.unmasked",
        channel="API",
        purpose=purpose,
        result=verdict,
    )
    if verdict.decision != "ALLOW" or not caller.mfa_verified:
        await session.commit()
        raise ForbiddenError(
            "Unmasked exports require elevated permission, purpose, and MFA step-up.",
            code="RESTRICTED_CLASS",
        )
    await apply_rls_context(
        session,
        company_id=caller.company_id,
        branch_ids=list(caller.assigned_branch_ids) if caller.assigned_branch_ids else None,
    )


def _safe_export_cell(value: object) -> str:
    raw = "" if value is None else str(value)
    return f"'{raw}" if raw and raw[0] in ("=", "+", "-", "@", "\t", "\r") else raw


def _serialize_export_csv(
    slices: list[Any], suppressed_count: int, report_code: str, is_unmasked: bool
) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        ["report_code", "period_date", "company_id", "branch_id", "department_id", "group_size", "metric_value", "suppressed_slices"]
    )
    for row in slices:
        writer.writerow([
            _safe_export_cell(row.metric_code),
            row.period_date.isoformat(),
            str(row.company_id),
            str(row.branch_id or ""),
            str(row.department_id or ""),
            row.group_size,
            str(row.metric_value),
            suppressed_count,
        ])
    if not slices:
        writer.writerow([_safe_export_cell(report_code), "", "", "", "", 0, "0.0000" if is_unmasked else "SUPPRESSED", suppressed_count])
    return buf.getvalue().encode("utf-8")


async def _generate_export_document(
    session: AsyncSession, caller: CallerIdentity, payload: ExportJobCreate
) -> UUID:
    await apply_rls_context(
        session,
        company_id=caller.company_id,
        branch_ids=["*"] if "HR_ADMIN" in caller.roles else (list(caller.assigned_branch_ids) or None),
    )
    rows = list(
        (
            await session.execute(
                select(HrReportingProjection)
                .where(
                    HrReportingProjection.company_id == caller.company_id,
                    HrReportingProjection.metric_code == payload.report_code,
                    HrReportingProjection.period_date >= payload.from_date,
                    HrReportingProjection.period_date <= payload.to_date,
                )
                .order_by(HrReportingProjection.period_date.desc())
            )
        )
        .scalars()
        .all()
    )
    company_wide = bool(set(caller.roles) & {"HR_ADMIN", "CFO", "CEO", "COO", "BOARD_CHAIRPERSON", "BOARD_MEMBER"})
    slices, suppressed = filter_and_suppress_projections(
        rows,
        consolidated=not payload.is_unmasked,
        assigned_branch_ids=caller.assigned_branch_ids,
        restrict_to_branches=not company_wide,
    )
    content = _serialize_export_csv(slices, suppressed, payload.report_code, payload.is_unmasked)
    ext = "csv" if payload.export_format == "CSV" else "xlsx.csv"
    return save_generated_document(
        caller,
        filename=f"{payload.report_code.lower()}_export.{ext}",
        content_type="text/csv",
        data=content,
        purpose=payload.purpose,
    )


# @nist au-2 "Audit export job creation and enforce MFA step-up for unmasked exports"
async def create_export_job(
    session: AsyncSession, caller: CallerIdentity, payload: ExportJobCreate
) -> HrExportJobs:
    """Queue and materialise a time-bounded export artifact, emitting ExportCompleted outbox event."""
    assert_metric_allowed(caller, payload.report_code)
    assert_dimensions_permitted_for_caller(caller, list(payload.dimensions))
    if payload.is_unmasked:
        await _authorize_unmasked_export(session, caller, payload.purpose)

    result_doc_id = await _generate_export_document(session, caller, payload)
    now = datetime.now(UTC)
    job = HrExportJobs(
        requested_by_user_id=caller.user_id,
        report_code=payload.report_code,
        filters_json={
            "company_id": str(caller.company_id),
            "export_format": payload.export_format,
            "from_date": payload.from_date.isoformat(),
            "to_date": payload.to_date.isoformat(),
            "dimensions": payload.dimensions,
        },
        purpose=payload.purpose,
        is_unmasked=payload.is_unmasked,
        result_document_id=result_doc_id,
        expires_at=now + timedelta(hours=DEFAULT_EXPORT_TTL_HOURS),
        job_status="DONE",
        created_by_user_id=caller.user_id,
    )
    session.add(job)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="EXPORT_JOB",
        aggregate_id=job.export_job_id,
        event_type="ExportCompleted",
        payload={
            "export_job_id": job.export_job_id,
            "report_code": job.report_code,
            "is_unmasked": job.is_unmasked,
            "result_document_id": result_doc_id,
            "job_status": job.job_status,
        },
    )
    await session.commit()
    await session.refresh(job)
    return job


async def list_export_jobs(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    limit: int = 100,
    offset: int = 0,
) -> list[HrExportJobs]:
    """List export jobs visible to caller in company scope with bounded pagination."""
    if isinstance(session, AsyncSession):
        await apply_rls_context(session, company_id=caller.company_id, branch_ids=["*"])
    company_users = select(HrEmployees.user_id).where(
        HrEmployees.company_id == caller.company_id, HrEmployees.user_id.is_not(None)
    )
    stmt = (
        select(HrExportJobs)
        .where(
            or_(
                HrExportJobs.filters_json["company_id"].astext == str(caller.company_id),
                HrExportJobs.requested_by_user_id.in_(company_users),
            )
        )
        .order_by(HrExportJobs.created_at.desc())
    )
    if "HR_ADMIN" not in caller.roles and "CTO" not in caller.roles:
        stmt = stmt.where(HrExportJobs.requested_by_user_id == caller.user_id)
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def expire_stale_export_jobs(
    session: AsyncSession,
    *,
    as_of: datetime | None = None,
    company_id: UUID | None = None,
) -> int:
    """Transition expired export jobs to EXPIRED status per HR-FR-052 retention policy."""
    now = as_of or datetime.now(UTC)
    stmt = select(HrExportJobs).where(
        HrExportJobs.job_status.in_(("QUEUED", "RUNNING", "DONE")),
        HrExportJobs.expires_at.is_not(None),
        HrExportJobs.expires_at <= now,
    )
    if company_id is not None:
        company_users = select(HrEmployees.user_id).where(
            HrEmployees.company_id == company_id, HrEmployees.user_id.is_not(None)
        )
        stmt = stmt.where(
            or_(
                HrExportJobs.filters_json["company_id"].astext == str(company_id),
                HrExportJobs.requested_by_user_id.in_(company_users),
            )
        )
    stale_jobs = (await session.execute(stmt.with_for_update())).scalars().all()
    for job in stale_jobs:
        job.job_status = "EXPIRED"
    await session.commit()
    return len(stale_jobs)
