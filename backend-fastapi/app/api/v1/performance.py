"""Module H9 — Performance, KPIs, SOPs, Goals & Reviews Routes (HR-SCR-13)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.performance import (
    GoalOut,
    GoalSetRequest,
    KpiCreate,
    KpiOut,
    KpiResultCreate,
    KpiResultOut,
    ReviewCycleInitRequest,
    ReviewOut,
    ReviewSubmitRequest,
    SopAcknowledgeOut,
    SopPublicationCreate,
    SopPublicationOut,
)
from app.services import performance as perf_service

router = APIRouter(prefix="/performance", tags=["performance"])


@router.post("/kpis", response_model=KpiOut, status_code=status.HTTP_201_CREATED)
async def create_kpi_route(
    payload: KpiCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("operational.kpi.manage",),
            resource_type="KPI",
            sensitivity_class="INTERNAL",
            domain="governance",
        )
    ),
) -> KpiOut:
    created = await perf_service.create_kpi(session, caller, payload)
    response.headers["Location"] = f"/api/v1/performance/kpis/{created.kpi_id}"
    return created  # type: ignore[return-value]


@router.get("/kpis", response_model=list[KpiOut])
async def list_kpis_route(
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("operational.kpi.manage", "employee.view", "org.performance.view"),
            resource_type="KPI",
            sensitivity_class="INTERNAL",
            domain="governance",
        )
    ),
) -> list[KpiOut]:
    return await perf_service.list_kpis(session, caller, limit=limit, offset=offset)  # type: ignore[return-value]


@router.post("/kpi-results", response_model=KpiResultOut, status_code=status.HTTP_201_CREATED)
async def record_kpi_result_route(
    payload: KpiResultCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("operational.kpi.manage",),
            resource_type="KPI_RESULT",
            sensitivity_class="INTERNAL",
            domain="governance",
        )
    ),
) -> KpiResultOut:
    created = await perf_service.record_kpi_result(session, caller, payload)
    response.headers["Location"] = f"/api/v1/performance/kpi-results/{created.kpi_result_id}"
    return created  # type: ignore[return-value]


@router.post("/sops", response_model=SopPublicationOut, status_code=status.HTTP_201_CREATED)
async def publish_sop_route(
    payload: SopPublicationCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("sop.publish",),
            resource_type="SOP_PUBLICATION",
            sensitivity_class="INTERNAL",
            domain="governance",
        )
    ),
) -> SopPublicationOut:
    created = await perf_service.publish_sop(session, caller, payload)
    response.headers["Location"] = f"/api/v1/performance/sops/{created.sop_publication_id}"
    return created  # type: ignore[return-value]


@router.get("/sops/pending", response_model=list[SopPublicationOut])
async def list_pending_sops_route(
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("self.view", "review.self", "employee.view"),
            resource_type="SOP_PUBLICATION",
            sensitivity_class="INTERNAL",
            self_scoped=True,
        )
    ),
) -> list[SopPublicationOut]:
    return await perf_service.list_pending_sops_for_employee(
        session, caller, limit=limit, offset=offset
    )  # type: ignore[return-value]


@router.post("/sops/{sop_publication_id}/acknowledge", response_model=SopAcknowledgeOut, status_code=status.HTTP_201_CREATED)
async def acknowledge_sop_route(
    sop_publication_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("self.update", "self.view", "review.self"),
            resource_type="SOP_ACKNOWLEDGEMENT",
            sensitivity_class="INTERNAL",
            self_scoped=True,
        )
    ),
) -> SopAcknowledgeOut:
    return await perf_service.acknowledge_sop(session, caller, sop_publication_id)  # type: ignore[return-value]


@router.put("/goals", response_model=list[GoalOut])
async def set_employee_cycle_goals_route(
    payload: GoalSetRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("review.manage", "employee.lifecycle.manage", "review.self"),
            resource_type="GOALS",
            sensitivity_class="CONFIDENTIAL",
            self_scoped=True,
            domain="governance",
        )
    ),
) -> list[GoalOut]:
    return await perf_service.set_employee_cycle_goals(session, caller, payload)  # type: ignore[return-value]


@router.post("/reviews/initiate", response_model=list[ReviewOut], status_code=status.HTTP_201_CREATED)
async def initiate_review_cycle_route(
    payload: ReviewCycleInitRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("review.manage", "employee.lifecycle.manage"),
            resource_type="PERFORMANCE_REVIEW",
            sensitivity_class="CONFIDENTIAL",
            domain="governance",
        )
    ),
) -> list[ReviewOut]:
    return await perf_service.initiate_review_cycle(session, caller, payload)  # type: ignore[return-value]


@router.post("/reviews/{review_id}/submit", response_model=ReviewOut)
async def submit_review_route(
    review_id: UUID,
    payload: ReviewSubmitRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("review.self", "review.manage", "employee.lifecycle.manage"),
            resource_type="PERFORMANCE_REVIEW",
            sensitivity_class="CONFIDENTIAL",
            self_scoped=True,
            domain="governance",
        )
    ),
) -> ReviewOut:
    return await perf_service.submit_review(session, caller, review_id, payload)  # type: ignore[return-value]


@router.get("/reviews", response_model=list[ReviewOut])
async def list_visible_reviews_route(
    employee_id: UUID | None = Query(default=None),
    review_cycle_code: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("review.self", "review.manage", "employee.lifecycle.manage"),
            resource_type="PERFORMANCE_REVIEW",
            sensitivity_class="CONFIDENTIAL",
            self_scoped=True,
            domain="governance",
        )
    ),
) -> list[ReviewOut]:
    return await perf_service.list_visible_reviews(
        session,
        caller,
        employee_id=employee_id,
        review_cycle_code=review_cycle_code,
        limit=limit,
        offset=offset,
    )  # type: ignore[return-value]
