"""Department and team routes (HR-FR-002 / HR-FSD-002, ADR-0026)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp, require_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.org import (
    DepartmentCreate,
    DepartmentOut,
    DepartmentUpdate,
    TeamCreate,
    TeamOut,
    TeamUpdate,
)
from app.services import organisation as org_service

router = APIRouter(prefix="/org", tags=["organisation"])

_MANAGE = "org.department.manage"
_READ_ACTIONS = ("org.configure", "employee.directory.view", "employee.view")


@router.post("/departments", response_model=DepartmentOut, status_code=status.HTTP_201_CREATED)
async def create_department_route(
    payload: DepartmentCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(require_pdp(_MANAGE, resource_type="DEPARTMENT", domain="config")),
) -> DepartmentOut:
    return await org_service.create_department(session, caller, payload)  # type: ignore[return-value]


@router.get("/departments", response_model=list[DepartmentOut])
async def list_departments_route(
    branch_id: UUID | None = None,
    company_id: UUID | None = None,
    include_closed: bool = False,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            _READ_ACTIONS,
            resource_type="DEPARTMENT",
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )
    ),
) -> list[DepartmentOut]:
    return await org_service.list_departments(  # type: ignore[return-value]
        session,
        caller,
        branch_id,
        company_id=company_id,
        include_closed=include_closed,
        limit=limit,
        offset=offset,
    )


@router.patch("/departments/{department_id}", response_model=DepartmentOut)
async def update_department_route(
    department_id: UUID,
    payload: DepartmentUpdate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(require_pdp(_MANAGE, resource_type="DEPARTMENT", domain="config")),
) -> DepartmentOut:
    return await org_service.update_department(session, caller, department_id, payload)  # type: ignore[return-value]


@router.post("/departments/{department_id}/close", response_model=DepartmentOut)
async def close_department_route(
    department_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(require_pdp(_MANAGE, resource_type="DEPARTMENT", domain="config")),
) -> DepartmentOut:
    return await org_service.close_department(session, caller, department_id)  # type: ignore[return-value]


@router.post("/teams", response_model=TeamOut, status_code=status.HTTP_201_CREATED)
async def create_team_route(
    payload: TeamCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(require_pdp(_MANAGE, resource_type="TEAM", domain="config")),
) -> TeamOut:
    return await org_service.create_team(session, caller, payload)  # type: ignore[return-value]


@router.get("/teams", response_model=list[TeamOut])
async def list_teams_route(
    department_id: UUID | None = None,
    company_id: UUID | None = None,
    include_closed: bool = False,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            (*_READ_ACTIONS, "team.view"),
            resource_type="TEAM",
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )
    ),
) -> list[TeamOut]:
    return await org_service.list_teams(  # type: ignore[return-value]
        session,
        caller,
        company_id=company_id,
        department_id=department_id,
        include_closed=include_closed,
        limit=limit,
        offset=offset,
    )


@router.patch("/teams/{team_id}", response_model=TeamOut)
async def update_team_route(
    team_id: UUID,
    payload: TeamUpdate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(require_pdp(_MANAGE, resource_type="TEAM", domain="config")),
) -> TeamOut:
    return await org_service.update_team(session, caller, team_id, payload)  # type: ignore[return-value]


@router.post("/teams/{team_id}/close", response_model=TeamOut)
async def close_team_route(
    team_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(require_pdp(_MANAGE, resource_type="TEAM", domain="config")),
) -> TeamOut:
    return await org_service.close_team(session, caller, team_id)  # type: ignore[return-value]
