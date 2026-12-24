"""Domain services for Module H11 – Reporting Projections & Purpose-Logged Exports."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ForbiddenError
from app.models.h1_org import HrPositions
from app.models.h11_reporting import HrExportJobs, HrReportingProjection
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h4_lifecycle import HrSeparations
from app.models.h5_attendance import HrAttendanceExceptions
from app.models.h6_leave import HrLeaveRequests
from app.models.h7_payroll import HrPayrollPeriods, HrPayrollResults, HrPayrollRuns
from app.models.outbox import HrInboxEvent
from app.pdp.engine import ResourceContext, evaluate_policy, record_policy_decision
from app.schemas.reporting import (
    ExecutiveMetricSummaryOut,
    ExecutiveSummaryRequest,
    ExecutiveSummaryResponse,
    ExportJobCreate,
    ProjectionRefreshOut,
    ProjectionRefreshRequest,
    ReportingQueryRequest,
    ReportingResponse,
    ReportingSliceOut,
)
from app.services.outbox import enqueue_outbox_event

MIN_CONSOLIDATED_GROUP_SIZE = 5
DEFAULT_EXPORT_TTL_HOURS = 24
PAYROLL_METRICS = frozenset({"PAYROLL_COST"})
CTO_DENIED_METRICS = frozenset({"PAYROLL_COST", "EXPENSE_TOTAL"})
BOARD_GRANULAR_DIMENSIONS = frozenset({"department", "designation", "employment_type"})


def filter_and_suppress_projections(
    rows: list[Any],
    *,
    consolidated: bool,
    assigned_branch_ids: tuple[UUID, ...],
    restrict_to_branches: bool,
) -> tuple[list[ReportingSliceOut], int]:
    """Filter projections by branch scope and suppress small groups (< 5) on consolidated views."""
    visible: list[ReportingSliceOut] = []
    suppressed_count = 0

    for row in rows:
        if restrict_to_branches:
            if row.branch_id is None or row.branch_id not in assigned_branch_ids:
                continue

        if consolidated and row.group_size < MIN_CONSOLIDATED_GROUP_SIZE:
            suppressed_count += 1
            continue

        visible.append(
            ReportingSliceOut(
                projection_id=row.projection_id,
                metric_code=row.metric_code,
                period_date=row.period_date,
                company_id=row.company_id,
                branch_id=row.branch_id,
                department_id=row.department_id,
                designation_id=row.designation_id,
                group_size=row.group_size,
                metric_value=row.metric_value,
            )
        )
    return visible, suppressed_count


def assert_dimensions_permitted_for_caller(
    caller: CallerIdentity, dimensions: list[str]
) -> None:
    """Block overly granular dimensions for Board consolidated governance roles (Issue #17)."""
    is_board = any(r in caller.roles for r in ("BOARD_CHAIRPERSON", "BOARD_MEMBER"))
    if is_board and (set(dimensions) & BOARD_GRANULAR_DIMENSIONS):
        raise ForbiddenError(
            "Consolidated Board roles cannot query granular department, designation, or employment_type dimensions.",
            code="OUT_OF_SCOPE",
        )


def _assert_metric_allowed(caller: CallerIdentity, metric_code: str) -> None:
    if "CTO" in caller.roles and metric_code in CTO_DENIED_METRICS:
        raise ForbiddenError(
            f"CTO role is not permitted to view finance/payroll metric '{metric_code}'.",
            code="RESTRICTED_CLASS",
        )
    if metric_code not in PAYROLL_METRICS:
        return
    verdict = evaluate_policy(
        caller,
        ResourceContext(
            resource_type="PAYROLL_REPORT",
            company_id=caller.company_id,
            sensitivity_class="RESTRICTED_PAYROLL",
        ),
        "payroll.cost.view",
        channel="API",
        purpose="View payroll cost analytics",
    )
    if verdict.decision != "ALLOW":
        raise ForbiddenError(verdict.detail, code=verdict.reason_code)


def aggregate_executive_metrics(
    rows: list[Any],
    *,
    allowed_metrics: set[str] | None = None,
) -> tuple[list[ExecutiveMetricSummaryOut], int]:
    """Roll up reporting slices per metric and suppress combined cells with group_size < 5."""
    grouped: dict[str, tuple[int, Decimal]] = {}
    for row in rows:
        if allowed_metrics is not None and row.metric_code not in allowed_metrics:
            continue
        prev_size, prev_val = grouped.get(row.metric_code, (0, Decimal("0.0000")))
        grouped[row.metric_code] = (prev_size + int(row.group_size), prev_val + Decimal(row.metric_value))

    summaries: list[ExecutiveMetricSummaryOut] = []
    suppressed_count = 0
    for metric_code in sorted(grouped.keys()):
        total_size, total_val = grouped[metric_code]
        is_suppressed = total_size < MIN_CONSOLIDATED_GROUP_SIZE
        if is_suppressed:
            suppressed_count += 1
        summaries.append(
            ExecutiveMetricSummaryOut(
                metric_code=metric_code,
                total_group_size=total_size,
                total_value=None if is_suppressed else total_val,
                suppressed=is_suppressed,
            )
        )
    return summaries, suppressed_count


async def query_workforce_metrics(
    session: AsyncSession, caller: CallerIdentity, payload: ReportingQueryRequest
) -> ReportingResponse:
    _assert_metric_allowed(caller, payload.metric_code)
    assert_dimensions_permitted_for_caller(caller, list(payload.dimensions))

    stmt = select(HrReportingProjection).where(
        HrReportingProjection.company_id == caller.company_id,
        HrReportingProjection.metric_code == payload.metric_code,
        HrReportingProjection.period_date >= payload.from_date,
        HrReportingProjection.period_date <= payload.to_date,
    )
    if payload.branch_id is not None:
        stmt = stmt.where(HrReportingProjection.branch_id == payload.branch_id)
    if payload.department_id is not None:
        stmt = stmt.where(HrReportingProjection.department_id == payload.department_id)

    rows = list((await session.execute(stmt)).scalars().all())
    is_board_or_exec = any(r in caller.roles for r in ("BOARD_CHAIRPERSON", "BOARD_MEMBER", "CEO", "COO"))
    restrict_branches = "BRANCH_MANAGER" in caller.roles and "HR_ADMIN" not in caller.roles and not is_board_or_exec

    visible, suppressed = filter_and_suppress_projections(
        rows,
        consolidated=payload.consolidated or is_board_or_exec,
        assigned_branch_ids=caller.assigned_branch_ids,
        restrict_to_branches=restrict_branches,
    )
    return ReportingResponse(
        metric_code=payload.metric_code,
        suppressed_slice_count=suppressed,
        items=visible,
    )


async def create_export_job(
    session: AsyncSession, caller: CallerIdentity, payload: ExportJobCreate
) -> HrExportJobs:
    _assert_metric_allowed(caller, payload.report_code)

    if payload.is_unmasked:
        res = ResourceContext(
            resource_type="HR_EXPORT",
            company_id=caller.company_id,
            sensitivity_class="CONFIDENTIAL",
        )
        verdict = evaluate_policy(
            caller,
            res,
            "report.export.unmasked",
            channel="API",
            purpose=payload.purpose,
        )
        await record_policy_decision(
            session,
            caller=caller,
            resource=res,
            action="report.export.unmasked",
            channel="API",
            purpose=payload.purpose,
            result=verdict,
        )
        if verdict.decision != "ALLOW" or not caller.mfa_verified:
            await session.commit()
            raise ForbiddenError(
                "Unmasked exports require elevated permission, purpose, and MFA step-up.",
                code="RESTRICTED_CLASS",
            )

    now = datetime.now(timezone.utc)
    job = HrExportJobs(
        requested_by_user_id=caller.user_id,
        report_code=payload.report_code,
        filters_json={
            "export_format": payload.export_format,
            "from_date": payload.from_date.isoformat(),
            "to_date": payload.to_date.isoformat(),
            "dimensions": payload.dimensions,
        },
        purpose=payload.purpose,
        is_unmasked=payload.is_unmasked,
        expires_at=now + timedelta(hours=DEFAULT_EXPORT_TTL_HOURS),
        job_status="QUEUED",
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
            "job_status": job.job_status,
        },
    )
    await session.commit()
    await session.refresh(job)
    return job


async def refresh_reporting_projections(
    session: AsyncSession, caller: CallerIdentity, payload: ProjectionRefreshRequest
) -> ProjectionRefreshOut:
    """Materialise company & branch reporting slices across H1-H9 into hr_reporting_projection."""
    period_date = payload.as_of_date or payload.to_date
    now = datetime.now(timezone.utc)

    headcount_rows = (
        await session.execute(
            select(HrEmployeeAssignments.branch_id, func.count(HrEmployees.employee_id))
            .join(HrEmployees, HrEmployees.employee_id == HrEmployeeAssignments.employee_id)
            .where(
                HrEmployees.company_id == caller.company_id,
                HrEmployees.employee_status.in_(("ACTIVE", "ON_NOTICE")),
                HrEmployeeAssignments.is_primary.is_(True),
                HrEmployeeAssignments.valid_until.is_(None),
            )
            .group_by(HrEmployeeAssignments.branch_id)
        )
    ).all()

    joiner_count = (
        await session.execute(
            select(func.count(HrEmployees.employee_id)).where(
                HrEmployees.company_id == caller.company_id,
                HrEmployees.joining_date >= payload.from_date,
                HrEmployees.joining_date <= payload.to_date,
            )
        )
    ).scalar_one()

    leaver_count = (
        await session.execute(
            select(func.count(HrSeparations.separation_id))
            .join(HrEmployees, HrEmployees.employee_id == HrSeparations.employee_id)
            .where(
                HrEmployees.company_id == caller.company_id,
                HrSeparations.last_working_day >= payload.from_date,
                HrSeparations.last_working_day <= payload.to_date,
            )
        )
    ).scalar_one()

    vacancy_count = (
        await session.execute(
            select(func.count(HrPositions.position_id)).where(
                HrPositions.company_id == caller.company_id,
                HrPositions.position_status == "VACANT",
            )
        )
    ).scalar_one()

    exception_count = (
        await session.execute(
            select(func.count(HrAttendanceExceptions.exception_id))
            .join(HrEmployees, HrEmployees.employee_id == HrAttendanceExceptions.employee_id)
            .where(
                HrEmployees.company_id == caller.company_id,
                HrAttendanceExceptions.review_status == "OPEN",
            )
        )
    ).scalar_one()

    leave_days = (
        await session.execute(
            select(func.coalesce(func.sum(HrLeaveRequests.days_requested), 0))
            .join(HrEmployees, HrEmployees.employee_id == HrLeaveRequests.employee_id)
            .where(
                HrEmployees.company_id == caller.company_id,
                HrLeaveRequests.request_status == "APPROVED",
                HrLeaveRequests.from_date <= payload.to_date,
                HrLeaveRequests.to_date >= payload.from_date,
            )
        )
    ).scalar_one()

    payroll_cost = (
        await session.execute(
            select(func.coalesce(func.sum(HrPayrollResults.gross_pay), 0))
            .join(HrPayrollRuns, HrPayrollRuns.payroll_run_id == HrPayrollResults.payroll_run_id)
            .join(HrPayrollPeriods, HrPayrollPeriods.payroll_period_id == HrPayrollRuns.payroll_period_id)
            .where(
                HrPayrollPeriods.company_id == caller.company_id,
                HrPayrollRuns.run_status == "FINALISED",
                HrPayrollPeriods.period_end >= payload.from_date,
                HrPayrollPeriods.period_start <= payload.to_date,
            )
        )
    ).scalar_one()

    inbox_expenses = (
        await session.execute(
            select(HrInboxEvent).where(HrInboxEvent.event_type == "ExpenseApproved")
        )
    ).scalars().all()
    expense_total = sum(
        (Decimal(str((row.payload or {}).get("approved_amount", "0.00"))) for row in inbox_expenses),
        Decimal("0.00"),
    )

    total_headcount = sum((int(cnt) for _, cnt in headcount_rows), 0)
    rows_to_add: list[HrReportingProjection] = [
        HrReportingProjection(
            metric_code="HEADCOUNT",
            period_date=period_date,
            company_id=caller.company_id,
            branch_id=branch_id,
            group_size=int(cnt),
            metric_value=Decimal(int(cnt)),
            refreshed_at=now,
        )
        for branch_id, cnt in headcount_rows
    ]

    company_metrics = [
        ("JOINERS", total_headcount, Decimal(int(joiner_count))),
        ("LEAVERS", total_headcount, Decimal(int(leaver_count))),
        ("VACANCIES", total_headcount, Decimal(int(vacancy_count))),
        ("ATTENDANCE_EXCEPTIONS", total_headcount, Decimal(int(exception_count))),
        ("LEAVE_UTILISATION", total_headcount, Decimal(leave_days)),
        ("PAYROLL_COST", total_headcount, Decimal(payroll_cost)),
        ("EXPENSE_TOTAL", max(len(inbox_expenses), total_headcount), expense_total),
    ]
    for m_code, grp_size, m_val in company_metrics:
        rows_to_add.append(
            HrReportingProjection(
                metric_code=m_code,
                period_date=period_date,
                company_id=caller.company_id,
                group_size=grp_size,
                metric_value=m_val,
                refreshed_at=now,
            )
        )

    for row in rows_to_add:
        session.add(row)
    await session.commit()
    refreshed_names = sorted({r.metric_code for r in rows_to_add})
    return ProjectionRefreshOut(
        period_date=period_date,
        rows_written=len(rows_to_add),
        metrics_refreshed=refreshed_names,
    )


async def get_executive_summary(
    session: AsyncSession, caller: CallerIdentity, payload: ExecutiveSummaryRequest
) -> ExecutiveSummaryResponse:
    """Return Fabric/Power-BI-ready executive rollups with role filtering and group_size >= 5."""
    stmt = select(HrReportingProjection).where(
        HrReportingProjection.company_id == caller.company_id,
        HrReportingProjection.period_date >= payload.from_date,
        HrReportingProjection.period_date <= payload.to_date,
    )
    effective_branch = payload.branch_id
    if "BRANCH_MANAGER" in caller.roles and "HR_ADMIN" not in caller.roles and caller.assigned_branch_ids:
        effective_branch = caller.assigned_branch_ids[0]
    if effective_branch is not None:
        stmt = stmt.where(HrReportingProjection.branch_id == effective_branch)
    if payload.department_id is not None:
        stmt = stmt.where(HrReportingProjection.department_id == payload.department_id)

    rows = list((await session.execute(stmt)).scalars().all())
    candidate_metrics = {r.metric_code for r in rows}
    permitted_metrics: set[str] = set()
    for m in candidate_metrics:
        try:
            _assert_metric_allowed(caller, m)
            permitted_metrics.add(m)
        except ForbiddenError:
            continue

    summaries, suppressed_count = aggregate_executive_metrics(rows, allowed_metrics=permitted_metrics)
    return ExecutiveSummaryResponse(
        from_date=payload.from_date,
        to_date=payload.to_date,
        branch_id=effective_branch,
        department_id=payload.department_id,
        suppressed_metric_count=suppressed_count,
        metrics=summaries,
    )


async def list_export_jobs(session: AsyncSession, caller: CallerIdentity) -> list[HrExportJobs]:
    stmt = select(HrExportJobs).order_by(HrExportJobs.created_at.desc())
    if "HR_ADMIN" not in caller.roles and "CTO" not in caller.roles:
        stmt = stmt.where(HrExportJobs.requested_by_user_id == caller.user_id)
    return list((await session.execute(stmt)).scalars().all())


async def expire_stale_export_jobs(
    session: AsyncSession, *, as_of: datetime | None = None
) -> int:
    """Transition expired export jobs to EXPIRED status per HR-FR-052 retention policy."""
    now = as_of or datetime.now(timezone.utc)
    stale_jobs = (
        await session.execute(
            select(HrExportJobs).where(
                HrExportJobs.job_status.in_(("QUEUED", "RUNNING", "DONE")),
                HrExportJobs.expires_at.is_not(None),
                HrExportJobs.expires_at <= now,
            )
        )
    ).scalars().all()
    for job in stale_jobs:
        job.job_status = "EXPIRED"
    await session.commit()
    return len(stale_jobs)
