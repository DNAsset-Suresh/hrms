"""Employee self-service routes (HR-SCR-05, HR-FR-011, HR-FSD-008)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.core.errors import ForbiddenError
from app.db.session import get_db
from app.pdp.dependencies import require_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.employees import (
    ChangeRequestCreate,
    ChangeRequestOut,
    ChangeRequestStatus,
    EmployeeOut,
    SelfContactCreate,
    SelfContactOut,
)
from app.services import employee as emp_service

router = APIRouter(prefix="/me", tags=["self-service"])


@router.get("", response_model=EmployeeOut)
async def get_my_profile_route(
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("self.view", resource_type="EMPLOYEE", sensitivity_class="CONFIDENTIAL", self_scoped=True)
    ),
) -> EmployeeOut:
    """Return the authenticated employee's own HRMS profile."""
    if caller.employee_id is None:
        raise ForbiddenError("An employee profile is required for self-service views.")
    return await emp_service.get_employee_profile(session, caller, caller.employee_id)


@router.get("/contacts", response_model=list[SelfContactOut])
async def list_my_contacts_route(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("self.view", resource_type="SELF_CONTACT", sensitivity_class="CONFIDENTIAL", self_scoped=True)
    ),
) -> list[SelfContactOut]:
    return await emp_service.list_my_contacts(session, caller, limit=limit, offset=offset)


@router.post("/contacts", response_model=SelfContactOut, status_code=status.HTTP_201_CREATED)
async def add_self_contact_route(
    payload: SelfContactCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("self.update", resource_type="SELF_CONTACT", sensitivity_class="CONFIDENTIAL", self_scoped=True)
    ),
) -> SelfContactOut:
    created = await emp_service.add_self_contact(session, caller, payload)
    response.headers["Location"] = "/api/v1/me/contacts"
    return created


@router.get("/change-requests", response_model=list[ChangeRequestOut])
async def list_my_change_requests_route(
    request_status: ChangeRequestStatus | None = Query(default=None, alias="status"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("self.view", resource_type="CHANGE_REQUEST", sensitivity_class="CONFIDENTIAL", self_scoped=True)
    ),
) -> list[ChangeRequestOut]:
    return await emp_service.list_my_change_requests(  # type: ignore[return-value]
        session, caller, request_status=request_status, limit=limit, offset=offset
    )


@router.post("/change-requests", response_model=ChangeRequestOut, status_code=status.HTTP_201_CREATED)
async def submit_change_request_route(
    payload: ChangeRequestCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("self.update", resource_type="CHANGE_REQUEST", sensitivity_class="CONFIDENTIAL", self_scoped=True)
    ),
) -> ChangeRequestOut:
    created = await emp_service.submit_change_request(session, caller, payload)
    response.headers["Location"] = f"/api/v1/me/change-requests/{created.change_request_id}"
    return created  # type: ignore[return-value]
