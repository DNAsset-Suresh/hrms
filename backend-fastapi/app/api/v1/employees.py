"""Employee master, assignments, statutory IDs, bank tokens & documents routes (HR-SCR-04)."""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Path, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp, require_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.employees import (
    AssignmentCreate,
    AssignmentEnd,
    AssignmentOut,
    BankAccountCreate,
    BankAccountOut,
    ChangeRequestDecide,
    ChangeRequestOut,
    ChangeRequestStatus,
    EmployeeCreate,
    EmployeeDocumentCreate,
    EmployeeDocumentOut,
    EmployeeOptionOut,
    EmployeeOut,
    EmployeeStatus,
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


@router.get("", response_model=list[EmployeeOut] | list[EmployeeOptionOut])
async def list_employees_route(
    search: str | None = Query(default=None, max_length=120),
    branch_id: UUID | None = None,
    employee_status: EmployeeStatus | None = Query(default=None, alias="status"),
    view: Literal["full", "options"] = "full",
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("employee.view", "employee.directory.view", "employee.lifecycle.manage"),
            resource_type="EMPLOYEE",
            sensitivity_class="PUBLIC_DIRECTORY",
        )
    ),
) -> list[EmployeeOut] | list[EmployeeOptionOut]:
    return await emp_service.list_employees(
        session,
        caller,
        search=search,
        branch_id=branch_id,
        employee_status=employee_status,
        view=view,
        limit=limit,
        offset=offset,
    )


@router.get("/change-requests", response_model=list[ChangeRequestOut])
async def list_change_requests_route(
    request_status: ChangeRequestStatus | None = Query(default=None, alias="status"),
    employee_id: UUID | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("employee.lifecycle.manage", resource_type="CHANGE_REQUEST", sensitivity_class="CONFIDENTIAL")
    ),
) -> list[ChangeRequestOut]:
    return await emp_service.list_change_requests(  # type: ignore[return-value]
        session,
        caller,
        request_status=request_status,
        employee_id=employee_id,
        limit=limit,
        offset=offset,
    )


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
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("employee.lifecycle.manage", resource_type="EMPLOYEE_ASSIGNMENT", sensitivity_class="CONFIDENTIAL")
    ),
) -> AssignmentOut:
    created = await emp_service.create_assignment(session, caller, employee_id, payload)
    response.headers["Location"] = f"/api/v1/employees/{employee_id}/assignments/{created.assignment_id}"
    return created  # type: ignore[return-value]


@router.post("/{employee_id}/assignments/{assignment_id}/end", response_model=AssignmentOut)
async def end_assignment_route(
    employee_id: UUID,
    assignment_id: UUID,
    payload: AssignmentEnd,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("employee.lifecycle.manage", resource_type="EMPLOYEE_ASSIGNMENT", sensitivity_class="CONFIDENTIAL")
    ),
) -> AssignmentOut:
    return await emp_service.end_assignment(  # type: ignore[return-value]
        session, caller, employee_id, assignment_id, payload.valid_until
    )


@router.get("/{employee_id}/assignments", response_model=list[AssignmentOut])
async def list_assignments_route(
    employee_id: UUID,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
) -> list[AssignmentOut]:
    return await emp_service.list_employee_assignments(  # type: ignore[return-value]
        session, caller, employee_id, limit=limit, offset=offset
    )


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
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("employee.lifecycle.manage", resource_type="BANK_ACCOUNT", sensitivity_class="CONFIDENTIAL")
    ),
) -> BankAccountOut:
    created = await emp_service.add_bank_account(session, caller, employee_id, payload)
    response.headers["Location"] = f"/api/v1/employees/{employee_id}/bank-accounts"
    return created  # type: ignore[return-value]


@router.get("/{employee_id}/bank-accounts", response_model=list[BankAccountOut])
async def list_bank_accounts_route(
    employee_id: UUID,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
) -> list[BankAccountOut]:
    return await emp_service.list_employee_bank_accounts(  # type: ignore[return-value]
        session, caller, employee_id, limit=limit, offset=offset
    )


@router.post("/{employee_id}/documents", response_model=EmployeeDocumentOut, status_code=status.HTTP_201_CREATED)
async def register_employee_document_route(
    employee_id: UUID,
    payload: EmployeeDocumentCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("employee.lifecycle.manage", resource_type="EMPLOYEE_DOCUMENT", sensitivity_class="CONFIDENTIAL")
    ),
) -> EmployeeDocumentOut:
    created = await emp_service.register_employee_document(session, caller, employee_id, payload)
    response.headers["Location"] = f"/api/v1/employees/{employee_id}/documents/{created.employee_document_id}"
    return created  # type: ignore[return-value]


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
