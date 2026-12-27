"""HR reporting dashboards and purpose-logged exports routes (HR-SCR-16)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.reporting import (
    ExecutiveSummaryRequest,
    ExecutiveSummaryResponse,
    ExportJobCreate,
    ExportJobOut,
    ProjectionRefreshOut,
    ProjectionRefreshRequest,
    ReportingQueryRequest,
    ReportingResponse,
)
from app.services import reporting as reporting_service

router = APIRouter(prefix="/reports", tags=["reporting"])


@router.post("/projections/refresh", response_model=ProjectionRefreshOut)
async def refresh_reporting_projections_route(
    payload: ProjectionRefreshRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("hr.dashboard.view", "payroll.cost.view", "org.performance.view"),
            resource_type="REPORTING_PROJECTION",
            sensitivity_class="INTERNAL",
            aggregation_level="consolidated",
        )
    ),
) -> ProjectionRefreshOut:
    return await reporting_service.refresh_reporting_projections(session, caller, payload)


@router.post("/executive-summary", response_model=ExecutiveSummaryResponse)
async def get_executive_summary_route(
    payload: ExecutiveSummaryRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("hr.dashboard.view", "branch.summary.view", "org.performance.view", "payroll.cost.view"),
            resource_type="REPORTING_PROJECTION",
            sensitivity_class="PUBLIC_DIRECTORY",
            aggregation_level="consolidated",
        )
    ),
) -> ExecutiveSummaryResponse:
    return await reporting_service.get_executive_summary(session, caller, payload)


@router.post("/metrics", response_model=ReportingResponse)
async def query_workforce_metrics_route(
    payload: ReportingQueryRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("hr.dashboard.view", "branch.summary.view", "org.performance.view", "payroll.cost.view", "employee.view"),
            resource_type="REPORTING_PROJECTION",
            sensitivity_class="PUBLIC_DIRECTORY",
            aggregation_level="consolidated",
            scope_from_caller=True,
        )
    ),
) -> ReportingResponse:
    return await reporting_service.query_workforce_metrics(session, caller, payload)


@router.get("/exports", response_model=list[ExportJobOut])
async def list_export_jobs_route(
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("hr.dashboard.view", "hr.records.view", "payroll.cost.view", "branch.summary.view", "security.audit.view"),
            resource_type="HR_EXPORT",
            sensitivity_class="INTERNAL",
            aggregation_level="consolidated",
            domain="technology",
        )
    ),
) -> list[ExportJobOut]:
    return await reporting_service.list_export_jobs(
        session, caller, limit=limit, offset=offset
    )  # type: ignore[return-value]


@router.post("/exports", response_model=ExportJobOut, status_code=status.HTTP_201_CREATED)
async def create_export_job_route(
    payload: ExportJobCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("hr.dashboard.view", "hr.records.view", "payroll.cost.view", "branch.summary.view"),
            resource_type="HR_EXPORT",
            sensitivity_class="PUBLIC_DIRECTORY",
            aggregation_level="consolidated",
        )
    ),
) -> ExportJobOut:
    created = await reporting_service.create_export_job(session, caller, payload)
    response.headers["Location"] = f"/api/v1/reports/exports/{created.export_job_id}"
    return created  # type: ignore[return-value]


@router.post("/exports/expire-stale")
async def expire_stale_export_jobs_route(
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("hr.dashboard.view", "policy.test.run"),
            resource_type="HR_EXPORT",
            sensitivity_class="INTERNAL",
            domain="governance",
        )
    ),
) -> dict[str, int]:
    count = await reporting_service.expire_stale_export_jobs(session, company_id=caller.company_id)
    return {"expired_count": count}
