"""Recruitment, approvals, candidates, interviews & offers routes (HR-SCR-06)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Path, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import ConnectorBundle
from app.connectors.registry import get_connectors
from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp, require_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.talent import (
    ApplicationCreate,
    ApplicationOut,
    ApplicationStage,
    ApprovalDecideRequest,
    CandidateCreate,
    CandidateOut,
    CandidateSource,
    InterviewCreate,
    InterviewOut,
    OfferAcceptRequest,
    OfferCreate,
    OfferOut,
    OfferStatus,
    RequisitionCreate,
    RequisitionOut,
)
from app.services import talent as talent_service

router = APIRouter(prefix="/talent", tags=["talent"])


@router.post("/requisitions", response_model=RequisitionOut, status_code=status.HTTP_201_CREATED)
async def create_requisition_route(
    payload: RequisitionCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("recruitment.manage", "employee.view"), resource_type="REQUISITION")
    ),
) -> RequisitionOut:
    created = await talent_service.create_requisition(session, caller, payload)
    response.headers["Location"] = f"/api/v1/talent/requisitions/{created.requisition_id}"
    return created  # type: ignore[return-value]


@router.get("/requisitions", response_model=list[RequisitionOut])
async def list_requisitions_route(
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("recruitment.manage", "employee.view"), resource_type="REQUISITION", sensitivity_class="PUBLIC_DIRECTORY")
    ),
) -> list[RequisitionOut]:
    return await talent_service.list_requisitions(
        session, caller, limit=limit, offset=offset
    )  # type: ignore[return-value]


@router.post("/requisitions/{requisition_id}/approvals/{step_no}", response_model=RequisitionOut)
async def decide_requisition_step_route(
    requisition_id: UUID,
    payload: ApprovalDecideRequest,
    step_no: int = Path(ge=1),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
) -> RequisitionOut:
    await talent_service.authorize_requisition_pdp(session, caller, requisition_id)
    return await talent_service.decide_requisition_step(session, caller, requisition_id, step_no, payload)  # type: ignore[return-value]


@router.post("/candidates", response_model=CandidateOut, status_code=status.HTTP_201_CREATED)
async def create_candidate_route(
    payload: CandidateCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("recruitment.manage", resource_type="CANDIDATE", sensitivity_class="CONFIDENTIAL")
    ),
) -> CandidateOut:
    created = await talent_service.create_candidate(session, caller, payload)
    response.headers["Location"] = f"/api/v1/talent/candidates/{created.candidate_id}"
    return created  # type: ignore[return-value]


@router.get("/candidates", response_model=list[CandidateOut])
async def list_candidates_route(
    source: CandidateSource | None = None,
    search: str | None = Query(default=None, max_length=120),
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("recruitment.manage", "onboarding.manage"), resource_type="CANDIDATE", sensitivity_class="CONFIDENTIAL")
    ),
) -> list[CandidateOut]:
    return await talent_service.list_candidates(
        session, caller, source=source, search=search, limit=limit, offset=offset
    )  # type: ignore[return-value]


@router.post("/applications", response_model=ApplicationOut, status_code=status.HTTP_201_CREATED)
async def create_application_route(
    payload: ApplicationCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("recruitment.manage", resource_type="APPLICATION", sensitivity_class="CONFIDENTIAL")
    ),
) -> ApplicationOut:
    created = await talent_service.create_application(session, caller, payload)
    response.headers["Location"] = f"/api/v1/talent/applications/{created.application_id}"
    return created  # type: ignore[return-value]


@router.get("/applications", response_model=list[ApplicationOut])
async def list_applications_route(
    requisition_id: UUID | None = None,
    stage: ApplicationStage | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("recruitment.manage", "onboarding.manage", "employee.view"), resource_type="APPLICATION", sensitivity_class="PUBLIC_DIRECTORY")
    ),
) -> list[ApplicationOut]:
    return await talent_service.list_applications(
        session, caller, requisition_id=requisition_id, application_stage=stage, limit=limit, offset=offset
    )  # type: ignore[return-value]


@router.post("/interviews", response_model=InterviewOut, status_code=status.HTTP_201_CREATED)
async def record_interview_route(
    payload: InterviewCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("recruitment.manage", resource_type="INTERVIEW", sensitivity_class="CONFIDENTIAL")
    ),
) -> InterviewOut:
    created = await talent_service.record_interview(session, caller, payload)
    response.headers["Location"] = f"/api/v1/talent/interviews/{created.interview_id}"
    return created  # type: ignore[return-value]


@router.get("/interviews", response_model=list[InterviewOut])
async def list_interviews_route(
    application_id: UUID | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("recruitment.manage", "onboarding.manage"), resource_type="INTERVIEW", sensitivity_class="CONFIDENTIAL")
    ),
) -> list[InterviewOut]:
    return await talent_service.list_interviews(
        session, caller, application_id=application_id, limit=limit, offset=offset
    )  # type: ignore[return-value]


@router.post("/offers", response_model=OfferOut, status_code=status.HTTP_201_CREATED)
async def create_offer_route(
    payload: OfferCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    connectors: ConnectorBundle = Depends(get_connectors),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("recruitment.manage", resource_type="OFFER", sensitivity_class="CONFIDENTIAL")
    ),
) -> OfferOut:
    created = await talent_service.create_offer(session, caller, payload, connectors=connectors)
    response.headers["Location"] = f"/api/v1/talent/offers/{created.offer_id}"
    return created


@router.get("/offers", response_model=list[OfferOut])
async def list_offers_route(
    application_id: UUID | None = None,
    offer_status: OfferStatus | None = Query(default=None, alias="status"),
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("recruitment.manage", "onboarding.manage", "payroll.view"), resource_type="OFFER", sensitivity_class="CONFIDENTIAL")
    ),
) -> list[OfferOut]:
    return await talent_service.list_offers(
        session, caller, application_id=application_id, offer_status=offer_status, limit=limit, offset=offset
    )


@router.post("/offers/{offer_id}/accept")
async def accept_offer_route(
    offer_id: UUID,
    payload: OfferAcceptRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    connectors: ConnectorBundle = Depends(get_connectors),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("recruitment.manage", "onboarding.manage"), resource_type="OFFER", sensitivity_class="CONFIDENTIAL")
    ),
) -> dict[str, str]:
    return await talent_service.accept_offer(session, caller, offer_id, payload, connectors=connectors)
