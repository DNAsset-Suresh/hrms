"""Domain services for Module H11 – Reporting Projections & Purpose-Logged Exports."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ForbiddenError
from app.models.h11_reporting import HrExportJobs, HrReportingProjection
from app.pdp.engine import ResourceContext, evaluate_policy, record_policy_decision
from app.schemas.reporting import (
    ExportJobCreate,
    ReportingQueryRequest,
    ReportingResponse,
    ReportingSliceOut,
)
from app.services.outbox import enqueue_outbox_event

MIN_CONSOLIDATED_GROUP_SIZE = 5
DEFAULT_EXPORT_TTL_HOURS = 24
PAYROLL_METRICS = frozenset({"PAYROLL_COST"})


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


def _assert_metric_allowed(caller: CallerIdentity, metric_code: str) -> None:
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


async def query_workforce_metrics(
    session: AsyncSession, caller: CallerIdentity, payload: ReportingQueryRequest
) -> ReportingResponse:
    _assert_metric_allowed(caller, payload.metric_code)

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
