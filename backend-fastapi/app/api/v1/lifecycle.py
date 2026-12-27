"""Module H4 — Lifecycle Movers, Separations & Leaver Revocation Routes (HR-SCR-07..08)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Path, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import ConnectorBundle
from app.connectors.registry import get_connectors
from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp, require_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.lifecycle import (
    FnfStatusUpdateRequest,
    LeaverExecuteRequest,
    LifecycleApprovalRequest,
    LifecycleEventCreate,
    LifecycleEventOut,
    SeparationInitiateRequest,
    SeparationOut,
)
from app.services import lifecycle as lifecycle_service

router = APIRouter(prefix="/lifecycle", tags=["lifecycle"])


@router.post("/events", response_model=LifecycleEventOut, status_code=status.HTTP_201_CREATED)
async def create_lifecycle_event_route(
    payload: LifecycleEventCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("employee.lifecycle.manage", resource_type="LIFECYCLE_EVENT", sensitivity_class="CONFIDENTIAL")
    ),
) -> LifecycleEventOut:
    return await lifecycle_service.create_lifecycle_event(session, caller, payload)


@router.get("/events", response_model=list[LifecycleEventOut])
async def list_lifecycle_events_route(
    employee_id: UUID | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("employee.lifecycle.manage", "employee.view"), resource_type="LIFECYCLE_EVENT", sensitivity_class="CONFIDENTIAL")
    ),
) -> list[LifecycleEventOut]:
    return await lifecycle_service.list_lifecycle_events(
        session, caller, employee_id=employee_id, limit=limit, offset=offset
    )


@router.post("/events/{lifecycle_event_id}/approvals/{step_no}", response_model=LifecycleEventOut)
async def decide_lifecycle_step_route(
    lifecycle_event_id: UUID,
    payload: LifecycleApprovalRequest,
    step_no: int = Path(ge=1),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("employee.lifecycle.manage", "review.manage"),
            resource_type="LIFECYCLE_EVENT",
            sensitivity_class="CONFIDENTIAL",
            domain="governance",
        )
    ),
) -> LifecycleEventOut:
    return await lifecycle_service.decide_lifecycle_step(
        session, caller, lifecycle_event_id, step_no, payload
    )


@router.post("/events/{lifecycle_event_id}/apply", response_model=LifecycleEventOut)
async def apply_lifecycle_event_route(
    lifecycle_event_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    connectors: ConnectorBundle = Depends(get_connectors),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("employee.lifecycle.manage", resource_type="LIFECYCLE_EVENT", sensitivity_class="CONFIDENTIAL")
    ),
) -> LifecycleEventOut:
    return await lifecycle_service.apply_lifecycle_event(
        session, caller, lifecycle_event_id, connectors=connectors
    )


@router.post("/separations", response_model=SeparationOut, status_code=status.HTTP_201_CREATED)
async def initiate_separation_route(
    payload: SeparationInitiateRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("employee.lifecycle.manage", resource_type="SEPARATION", sensitivity_class="CONFIDENTIAL")
    ),
) -> SeparationOut:
    return await lifecycle_service.initiate_separation(session, caller, payload)


@router.get("/separations", response_model=list[SeparationOut])
async def list_separations_route(
    separation_status: str | None = Query(default=None, alias="status", max_length=20),
    employee_id: UUID | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("employee.lifecycle.manage", "employee.view"),
            resource_type="SEPARATION",
            sensitivity_class="CONFIDENTIAL",
            scope_from_caller=True,
        )
    ),
) -> list[SeparationOut]:
    return await lifecycle_service.list_separations(
        session, caller, separation_status=separation_status, employee_id=employee_id, limit=limit, offset=offset
    )


@router.get("/separations/{separation_id}", response_model=SeparationOut)
async def get_separation_route(
    separation_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("employee.lifecycle.manage", "employee.view"), resource_type="SEPARATION", sensitivity_class="CONFIDENTIAL")
    ),
) -> SeparationOut:
    return await lifecycle_service.get_separation(session, caller, separation_id)


@router.post("/separations/{separation_id}/execute-exit", response_model=SeparationOut)
async def execute_leaver_exit_route(
    separation_id: UUID,
    payload: LeaverExecuteRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    connectors: ConnectorBundle = Depends(get_connectors),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("employee.lifecycle.manage", resource_type="SEPARATION", sensitivity_class="CONFIDENTIAL")
    ),
) -> SeparationOut:
    return await lifecycle_service.execute_leaver_exit(
        session, caller, separation_id, payload, connectors=connectors
    )


@router.post("/separations/{separation_id}/fnf-status", response_model=SeparationOut)
async def update_fnf_status_route(
    separation_id: UUID,
    payload: FnfStatusUpdateRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("employee.lifecycle.manage", "payroll.configure"), resource_type="SEPARATION", sensitivity_class="CONFIDENTIAL")
    ),
) -> SeparationOut:
    return await lifecycle_service.update_fnf_status(session, caller, separation_id, payload)
