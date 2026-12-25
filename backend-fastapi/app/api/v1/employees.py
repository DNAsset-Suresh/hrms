"""Employee master, assignments, statutory IDs, bank tokens & documents routes (HR-SCR-04)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Header, Path, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.employees import (
    AssignmentCreate,
    AssignmentOut,
    BankAccountCreate,
    BankAccountOut,
    ChangeRequestDecide,
    ChangeRequestOut,
    EmployeeCreate,
    EmployeeDocumentCreate,
    EmployeeDocumentOut,
    EmployeeOut,
    StatutoryIdMaskedOut,
    StatutoryIdType,
    StatutoryIdUnmaskedOut,
    StatutoryIdUnmaskRequest,
    StatutoryIdUpsert,
)
from app.services import employee as emp_service

router = APIRouter(prefix="/employees", tags=["employees"])


@router.post("", response_model=EmployeeOut, status_code=status.HTTP_201_CREATED)
async def create_employee_route(
    payload: EmployeeCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("employee.lifecycle.manage", resource_type="EMPLOYEE", sensitivity_class="CONFIDENTIAL")
    ),
) -> EmployeeOut:
    created = await emp_service.create_employee(session, caller, payload)
    response.headers["Location"] = f"/api/v1/employees/{created.employee_id}"
    return created


@router.get("/{employee_id}", response_model=EmployeeOut)
async def get_employee_route(
    employee_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
) -> EmployeeOut:
    return await emp_service.get_employee_profile(session, caller, employee_id)


@router.post("/{employee_id}/assignments", response_model=AssignmentOut, status_code=status.HTTP_201_CREATED)
async def create_assignment_route(
    employee_id: UUID,
    payload: AssignmentCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("employee.lifecycle.manage", resource_type="EMPLOYEE_ASSIGNMENT", sensitivity_class="CONFIDENTIAL")
    ),
) -> AssignmentOut:
    return await emp_service.create_assignment(session, caller, employee_id, payload)  # type: ignore[return-value]


@router.put("/{employee_id}/statutory-ids", response_model=StatutoryIdMaskedOut)
async def upsert_statutory_id_route(
    employee_id: UUID,
    payload: StatutoryIdUpsert,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("employee.lifecycle.manage", resource_type="STATUTORY_ID", sensitivity_class="CONFIDENTIAL")
    ),
) -> StatutoryIdMaskedOut:
    return await emp_service.upsert_statutory_id(session, caller, employee_id, payload)  # type: ignore[return-value]


@router.get("/{employee_id}/statutory-ids", response_model=list[StatutoryIdMaskedOut])
async def list_statutory_ids_route(
    employee_id: UUID,
    id_type: StatutoryIdType | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
) -> list[StatutoryIdMaskedOut]:
    return await emp_service.list_masked_statutory_ids(
        session, caller, employee_id, id_type=id_type, limit=limit, offset=offset
    )  # type: ignore[return-value]


@router.post("/{employee_id}/statutory-ids/{id_type}/unmask", response_model=StatutoryIdUnmaskedOut)
async def unmask_statutory_id_route(
    employee_id: UUID,
    payload: StatutoryIdUnmaskRequest,
    id_type: str = Path(min_length=2, max_length=20),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
) -> StatutoryIdUnmaskedOut:
    return await emp_service.unmask_statutory_id(session, caller, employee_id, id_type, payload.purpose)


@router.post("/{employee_id}/bank-accounts", response_model=BankAccountOut, status_code=status.HTTP_201_CREATED)
async def add_bank_account_route(
    employee_id: UUID,
    payload: BankAccountCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("employee.lifecycle.manage", resource_type="BANK_ACCOUNT", sensitivity_class="CONFIDENTIAL")
    ),
) -> BankAccountOut:
    return await emp_service.add_bank_account(session, caller, employee_id, payload)  # type: ignore[return-value]


@router.post("/{employee_id}/documents", response_model=EmployeeDocumentOut, status_code=status.HTTP_201_CREATED)
async def register_employee_document_route(
    employee_id: UUID,
    payload: EmployeeDocumentCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("employee.lifecycle.manage", resource_type="EMPLOYEE_DOCUMENT", sensitivity_class="CONFIDENTIAL")
    ),
) -> EmployeeDocumentOut:
    return await emp_service.register_employee_document(session, caller, employee_id, payload)  # type: ignore[return-value]


@router.get("/{employee_id}/documents/{employee_document_id}", response_model=EmployeeDocumentOut)
async def read_employee_document_route(
    employee_id: UUID,
    employee_document_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    x_access_purpose: str | None = Header(default=None, alias="X-Access-Purpose", max_length=500),
) -> EmployeeDocumentOut:
    return await emp_service.read_employee_document(  # type: ignore[return-value]
        session, caller, employee_id, employee_document_id, x_access_purpose
    )


@router.post("/change-requests/{change_request_id}/decide", response_model=ChangeRequestOut)
async def decide_change_request_route(
    change_request_id: UUID,
    payload: ChangeRequestDecide,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("employee.lifecycle.manage", resource_type="CHANGE_REQUEST", sensitivity_class="CONFIDENTIAL")
    ),
) -> ChangeRequestOut:
    return await emp_service.decide_change_request(session, caller, change_request_id, payload)  # type: ignore[return-value]
