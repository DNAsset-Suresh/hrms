"""Employee self-service routes (HR-SCR-05, HR-FR-011, HR-FSD-008)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.employees import (
    ChangeRequestCreate,
    ChangeRequestOut,
    SelfContactCreate,
    SelfContactOut,
)
from app.services import employees as emp_service

router = APIRouter(prefix="/me", tags=["self-service"])


@router.post("/contacts", response_model=SelfContactOut, status_code=status.HTTP_201_CREATED)
async def add_self_contact_route(
    payload: SelfContactCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("self.update", resource_type="SELF_CONTACT", sensitivity_class="CONFIDENTIAL", self_scoped=True)
    ),
) -> SelfContactOut:
    return await emp_service.add_self_contact(session, caller, payload)


@router.post("/change-requests", response_model=ChangeRequestOut, status_code=status.HTTP_201_CREATED)
async def submit_change_request_route(
    payload: ChangeRequestCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("self.update", resource_type="CHANGE_REQUEST", sensitivity_class="CONFIDENTIAL", self_scoped=True)
    ),
) -> ChangeRequestOut:
    return await emp_service.submit_change_request(session, caller, payload)  # type: ignore[return-value]
