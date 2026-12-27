"""Job title routes (HR-FR-003 / HR-FSD-003, ADR-0027)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp, require_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.org import DesignationCreate, DesignationOut, DesignationUpdate
from app.services import organisation as org_service

router = APIRouter(prefix="/org", tags=["organisation"])

_MANAGE = "org.designation.manage"
_READ_ACTIONS = (_MANAGE, "org.configure", "employee.directory.view", "employee.view")


@router.post("/designations", response_model=DesignationOut, status_code=status.HTTP_201_CREATED)
async def create_designation_route(
    payload: DesignationCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(require_pdp(_MANAGE, resource_type="DESIGNATION", domain="config")),
) -> DesignationOut:
    return await org_service.create_designation(session, caller, payload)  # type: ignore[return-value]


@router.get("/designations", response_model=list[DesignationOut])
async def list_designations_route(
    company_id: UUID | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            _READ_ACTIONS,
            resource_type="DESIGNATION",
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )
    ),
) -> list[DesignationOut]:
    target = org_service.resolve_setup_company(caller, company_id)
    return await org_service.list_designations(session, target, limit=limit, offset=offset)  # type: ignore[return-value]


@router.patch("/designations/{designation_id}", response_model=DesignationOut)
async def update_designation_route(
    designation_id: UUID,
    payload: DesignationUpdate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(require_pdp(_MANAGE, resource_type="DESIGNATION", domain="config")),
) -> DesignationOut:
    return await org_service.update_designation(session, caller, designation_id, payload)  # type: ignore[return-value]


@router.post("/designations/{designation_id}/close", response_model=DesignationOut)
async def close_designation_route(
    designation_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(require_pdp(_MANAGE, resource_type="DESIGNATION", domain="config")),
) -> DesignationOut:
    return await org_service.close_designation(session, caller, designation_id)  # type: ignore[return-value]
