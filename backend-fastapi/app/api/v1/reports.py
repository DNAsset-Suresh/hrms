"""HR reporting dashboards and purpose-logged exports routes (HR-SCR-16)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.reporting import (
    ExportJobCreate,
    ExportJobOut,
    ReportingQueryRequest,
    ReportingResponse,
)
from app.services import reporting as reporting_service

router = APIRouter(prefix="/reports", tags=["reporting"])


@router.post("/metrics", response_model=ReportingResponse)
async def query_workforce_metrics_route(
    payload: ReportingQueryRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("hr.dashboard.view", "branch.summary.view", "org.performance.view", "payroll.cost.view", "employee.view"),
            resource_type="REPORTING_PROJECTION",
            sensitivity_class="INTERNAL",
            aggregation_level="consolidated",
        )
    ),
) -> ReportingResponse:
    return await reporting_service.query_workforce_metrics(session, caller, payload)


@router.post("/exports", response_model=ExportJobOut, status_code=status.HTTP_201_CREATED)
async def create_export_job_route(
    payload: ExportJobCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("hr.dashboard.view", "hr.records.view", "payroll.cost.view", "branch.summary.view"),
            resource_type="HR_EXPORT",
            sensitivity_class="INTERNAL",
            aggregation_level="consolidated",
        )
    ),
) -> ExportJobOut:
    return await reporting_service.create_export_job(session, caller, payload)  # type: ignore[return-value]
