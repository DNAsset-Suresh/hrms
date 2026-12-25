"""Leave types, policies, ledger balances, workflows & restricted medical docs (HR-SCR-10)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Header, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.core.errors import ForbiddenError
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp, require_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.time import (
    LeaveAccrualRequest,
    LeaveApplyRequest,
    LeaveBalanceOut,
    LeaveDecideRequest,
    LeaveDocumentCreate,
    LeaveDocumentOut,
    LeavePolicyCreate,
    LeavePolicyOut,
    LeaveRecommendRequest,
    LeaveRequestOut,
    LeaveTypeCreate,
    LeaveTypeOut,
)
from app.services import time as leave_service

router = APIRouter(prefix="/leave", tags=["leave"])


@router.post("/types", response_model=LeaveTypeOut, status_code=status.HTTP_201_CREATED)
async def create_leave_type_route(
    payload: LeaveTypeCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("leave.manage", "org.configure"), resource_type="LEAVE_TYPE", domain="config")
    ),
) -> LeaveTypeOut:
    return await leave_service.create_leave_type(session, caller, payload)  # type: ignore[return-value]


@router.post("/policies", response_model=LeavePolicyOut, status_code=status.HTTP_201_CREATED)
async def create_leave_policy_route(
    payload: LeavePolicyCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("leave.manage", "org.configure"), resource_type="LEAVE_POLICY", domain="config")
    ),
) -> LeavePolicyOut:
    return await leave_service.create_leave_policy(session, caller, payload)  # type: ignore[return-value]


@router.post("/accruals", status_code=status.HTTP_201_CREATED)
async def record_leave_accrual_route(
    payload: LeaveAccrualRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("leave.manage", resource_type="LEAVE_LEDGER")
    ),
) -> dict[str, str]:
    row = await leave_service.record_leave_accrual(session, caller, payload)
    return {"ledger_id": str(row.ledger_id), "days": str(row.days)}


@router.get("/balances/{leave_type_id}", response_model=LeaveBalanceOut)
async def get_my_leave_balance_route(
    leave_type_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("leave.self", resource_type="LEAVE_LEDGER", self_scoped=True)
    ),
) -> LeaveBalanceOut:
    if caller.employee_id is None:
        raise ForbiddenError("Employee profile required.")
    bal = await leave_service.compute_ledger_balance(session, caller.employee_id, leave_type_id)
    return LeaveBalanceOut(employee_id=caller.employee_id, leave_type_id=leave_type_id, balance_days=bal)


@router.post("/requests", response_model=LeaveRequestOut, status_code=status.HTTP_201_CREATED)
async def apply_leave_route(
    payload: LeaveApplyRequest,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("leave.self", resource_type="LEAVE_REQUEST", self_scoped=True)
    ),
) -> LeaveRequestOut:
    created = await leave_service.apply_leave(session, caller, payload)
    response.headers["Location"] = f"/api/v1/leave/requests/{created.leave_request_id}"
    return created  # type: ignore[return-value]


@router.post("/requests/{leave_request_id}/recommend", response_model=LeaveRequestOut)
async def recommend_leave_route(
    leave_request_id: UUID,
    payload: LeaveRecommendRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("leave.recommend", "leave.manage"), resource_type="LEAVE_REQUEST")
    ),
) -> LeaveRequestOut:
    return await leave_service.recommend_leave(session, caller, leave_request_id, payload)  # type: ignore[return-value]


@router.post("/requests/{leave_request_id}/decide", response_model=LeaveRequestOut)
async def decide_leave_route(
    leave_request_id: UUID,
    payload: LeaveDecideRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("leave.approve", "leave.manage"), resource_type="LEAVE_REQUEST")
    ),
) -> LeaveRequestOut:
    return await leave_service.decide_leave(session, caller, leave_request_id, payload)  # type: ignore[return-value]


@router.post("/requests/{leave_request_id}/cancel", response_model=LeaveRequestOut)
async def cancel_leave_route(
    leave_request_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("leave.self", "leave.manage"), resource_type="LEAVE_REQUEST", self_scoped=True)
    ),
) -> LeaveRequestOut:
    return await leave_service.cancel_leave(session, caller, leave_request_id)  # type: ignore[return-value]


@router.post("/requests/{leave_request_id}/documents", response_model=LeaveDocumentOut, status_code=status.HTTP_201_CREATED)
async def attach_leave_document_route(
    leave_request_id: UUID,
    payload: LeaveDocumentCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("leave.self", "leave.manage"), resource_type="LEAVE_DOCUMENT", self_scoped=True)
    ),
) -> LeaveDocumentOut:
    return await leave_service.attach_leave_document(session, caller, leave_request_id, payload)  # type: ignore[return-value]


@router.get("/documents/{leave_document_id}", response_model=LeaveDocumentOut)
async def read_leave_document_route(
    leave_document_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    x_access_purpose: str | None = Header(default=None, alias="X-Access-Purpose", max_length=500),
) -> LeaveDocumentOut:
    return await leave_service.read_leave_document(  # type: ignore[return-value]
        session, caller, leave_document_id, x_access_purpose
    )
