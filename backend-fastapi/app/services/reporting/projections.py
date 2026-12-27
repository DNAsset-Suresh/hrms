"""Submodule B6.2c — Reporting projections, group_size >= 5 suppression & executive summary (Module H11)."""

from __future__ import annotations

from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ForbiddenError
from app.db.session import apply_rls_context
from app.models.h11_reporting import HrReportingProjection
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.reporting import (
    ExecutiveMetricSummaryOut,
    ExecutiveSummaryRequest,
    ExecutiveSummaryResponse,
    ReportingQueryRequest,
    ReportingResponse,
    ReportingSliceOut,
)

MIN_CONSOLIDATED_GROUP_SIZE = 5
DEFAULT_EXPORT_TTL_HOURS = 24
PAYROLL_METRICS = frozenset({"PAYROLL_COST"})
CTO_DENIED_METRICS = frozenset({"PAYROLL_COST", "EXPENSE_TOTAL"})
BOARD_GRANULAR_DIMENSIONS = frozenset({"department", "designation", "employment_type"})


# @nist ac-6 "Enforce small-cell suppression (group_size < 5) and branch ABAC scoping"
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
        if (
            restrict_to_branches
            and (row.branch_id is None or row.branch_id not in assigned_branch_ids)
        ):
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


def assert_dimensions_permitted_for_caller(caller: CallerIdentity, dimensions: list[str]) -> None:
    """Block overly granular dimensions for Board consolidated governance roles (Issue #17)."""
    is_board = any(r in caller.roles for r in ("BOARD_CHAIRPERSON", "BOARD_MEMBER"))
    if is_board and (set(dimensions) & BOARD_GRANULAR_DIMENSIONS):
        raise ForbiddenError(
            "Consolidated Board roles cannot query granular department, designation, or employment_type dimensions.",
            code="OUT_OF_SCOPE",
        )


# @nist ac-3 "Enforce metric sensitivity and CTO finance exclusions"
def assert_metric_allowed(caller: CallerIdentity, metric_code: str) -> None:
    """Verify caller authority for restricted financial or payroll analytics metrics."""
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


_assert_metric_allowed = assert_metric_allowed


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


def _resolve_reporting_branch_scope(
    caller: CallerIdentity,
    requested_branch_id: UUID | None,
) -> tuple[bool, list[UUID] | None]:
    """Resolve branch-restriction mode and allowed branch UUIDs; fail closed for unscoped branch roles."""
    is_board_or_exec = bool(
        set(caller.roles) & {"HR_ADMIN", "CEO", "CFO", "COO", "BOARD_CHAIRPERSON", "BOARD_MEMBER"}
    )
    restrict_branches = "BRANCH_MANAGER" in caller.roles and not is_board_or_exec
    if not restrict_branches:
        return False, ([requested_branch_id] if requested_branch_id is not None else None)
    if not caller.assigned_branch_ids or (
        requested_branch_id is not None and requested_branch_id not in caller.assigned_branch_ids
    ):
        raise ForbiddenError(
            "Requested branch is outside caller's assigned branch scope.",
            code="OUT_OF_SCOPE",
        )
    allowed = [requested_branch_id] if requested_branch_id is not None else list(caller.assigned_branch_ids)
    return True, allowed


async def query_workforce_metrics(
    session: AsyncSession, caller: CallerIdentity, payload: ReportingQueryRequest
) -> ReportingResponse:
    """Query metric slices in caller's company with branch scoping and small-cell suppression."""
    assert_metric_allowed(caller, payload.metric_code)
    assert_dimensions_permitted_for_caller(caller, list(payload.dimensions))
    restrict_branches, branch_filter = _resolve_reporting_branch_scope(caller, payload.branch_id)
    await apply_rls_context(
        session,
        company_id=caller.company_id,
        branch_ids=list(caller.assigned_branch_ids) if caller.assigned_branch_ids else None,
    )

    stmt = (
        select(HrReportingProjection)
        .where(
            HrReportingProjection.company_id == caller.company_id,
            HrReportingProjection.metric_code == payload.metric_code,
            HrReportingProjection.period_date >= payload.from_date,
            HrReportingProjection.period_date <= payload.to_date,
        )
        .order_by(HrReportingProjection.period_date.desc())
        .limit(500)
    )
    if branch_filter is not None:
        stmt = stmt.where(HrReportingProjection.branch_id.in_(branch_filter))
    if payload.department_id is not None:
        stmt = stmt.where(HrReportingProjection.department_id == payload.department_id)

    rows = list((await session.execute(stmt)).scalars().all())
    is_board_or_exec = any(r in caller.roles for r in ("BOARD_CHAIRPERSON", "BOARD_MEMBER", "CEO", "COO"))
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


async def get_executive_summary(
    session: AsyncSession, caller: CallerIdentity, payload: ExecutiveSummaryRequest
) -> ExecutiveSummaryResponse:
    """Return Fabric/Power-BI-ready executive rollups with role filtering and group_size >= 5."""
    if payload.department_id is not None:
        assert_dimensions_permitted_for_caller(caller, ["department"])
    restrict_branches, branch_filter = _resolve_reporting_branch_scope(caller, payload.branch_id)
    await apply_rls_context(
        session,
        company_id=caller.company_id,
        branch_ids=list(caller.assigned_branch_ids) if caller.assigned_branch_ids else None,
    )
    stmt = select(HrReportingProjection).where(
        HrReportingProjection.company_id == caller.company_id,
        HrReportingProjection.period_date >= payload.from_date,
        HrReportingProjection.period_date <= payload.to_date,
    )
    if branch_filter is not None:
        stmt = stmt.where(HrReportingProjection.branch_id.in_(branch_filter))
    if payload.department_id is not None:
        stmt = stmt.where(HrReportingProjection.department_id == payload.department_id)

    rows = list((await session.execute(stmt)).scalars().all())
    permitted_metrics = {
        m
        for m in {r.metric_code for r in rows}
        if _can_view_metric(caller, m)
    }
    summaries, suppressed_count = aggregate_executive_metrics(rows, allowed_metrics=permitted_metrics)
    return ExecutiveSummaryResponse(
        from_date=payload.from_date,
        to_date=payload.to_date,
        branch_id=(payload.branch_id or caller.assigned_branch_ids[0]) if restrict_branches else payload.branch_id,
        department_id=payload.department_id,
        suppressed_metric_count=suppressed_count,
        metrics=summaries,
    )


def _can_view_metric(caller: CallerIdentity, metric_code: str) -> bool:
    try:
        assert_metric_allowed(caller, metric_code)
    except ForbiddenError:
        return False
    return True
