"""Designations, grades, budgeted positions & reporting line routes (HR-FR-003..005)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp, require_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.org import (
    GradeCreate,
    GradeOut,
    PositionCreate,
    PositionOut,
    PositionStatus,
    PositionUpdate,
    ReportingLineCloseRequest,
    ReportingLineCreate,
    ReportingLineOut,
)
from app.services import organisation as org_service

router = APIRouter(prefix="/org", tags=["organisation"])


@router.post("/grades", response_model=GradeOut, status_code=status.HTTP_201_CREATED)
async def create_grade_route(
    payload: GradeCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("payroll.configure", resource_type="GRADE_BAND", sensitivity_class="RESTRICTED_PAYROLL")
    ),
) -> GradeOut:
    grade = await org_service.create_grade(session, caller, payload)
    return GradeOut(
        grade_id=grade.grade_id,
        company_id=grade.company_id,
        grade_code=grade.grade_code,
        band_min=grade.band_min,
        band_max=grade.band_max,
        currency_code=grade.currency_code,
    )


@router.get("/grades", response_model=list[GradeOut])
async def list_grades_route(
    company_id: UUID | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("org.configure", "employee.view", "payroll.view"),
            resource_type="GRADE",
            sensitivity_class="INTERNAL",
            domain="config",
        )
    ),
) -> list[GradeOut]:
    target_company_id = org_service.enforce_caller_company_scope(caller, company_id)
    return await org_service.list_grades(
        session, caller, target_company_id, limit=limit, offset=offset
    )


_MANAGE_POSITIONS = "org.position.manage"


def _position_guard() -> PdpDecisionResult:
    return Depends(require_pdp(_MANAGE_POSITIONS, resource_type="POSITION", domain="config"))


@router.post("/positions", response_model=PositionOut, status_code=status.HTTP_201_CREATED)
async def create_position_route(
    payload: PositionCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = _position_guard(),
) -> PositionOut:
    return await org_service.create_position(session, caller, payload)


@router.patch("/positions/{position_id}", response_model=PositionOut)
async def update_position_route(
    position_id: UUID,
    payload: PositionUpdate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = _position_guard(),
) -> PositionOut:
    return await org_service.update_position(session, caller, position_id, payload)


@router.post("/positions/{position_id}/freeze", response_model=PositionOut)
async def freeze_position_route(
    position_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = _position_guard(),
) -> PositionOut:
    return await org_service.freeze_position(session, caller, position_id)


@router.post("/positions/{position_id}/unfreeze", response_model=PositionOut)
async def unfreeze_position_route(
    position_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = _position_guard(),
) -> PositionOut:
    return await org_service.unfreeze_position(session, caller, position_id)


@router.post("/positions/{position_id}/close", response_model=PositionOut)
async def close_position_route(
    position_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = _position_guard(),
) -> PositionOut:
    return await org_service.close_position(session, caller, position_id)


@router.get("/positions", response_model=list[PositionOut])
async def list_positions_route(
    company_id: UUID | None = None,
    branch_id: UUID | None = None,
    department_id: UUID | None = None,
    position_status: PositionStatus | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            (_MANAGE_POSITIONS, "org.configure", "employee.directory.view", "employee.view", "recruitment.manage"),
            resource_type="POSITION",
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )
    ),
) -> list[PositionOut]:
    return await org_service.list_positions(
        session,
        caller,
        company_id=company_id,
        branch_id=branch_id,
        department_id=department_id,
        position_status=position_status,
        limit=limit,
        offset=offset,
    )


@router.post("/reporting-lines", response_model=ReportingLineOut, status_code=status.HTTP_201_CREATED)
async def create_reporting_line_route(
    payload: ReportingLineCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("employee.lifecycle.manage", resource_type="REPORTING_LINE")
    ),
) -> ReportingLineOut:
    return await org_service.create_reporting_line(session, caller, payload)  # type: ignore[return-value]


@router.post("/reporting-lines/{reporting_line_id}/close", response_model=ReportingLineOut)
async def close_reporting_line_route(
    reporting_line_id: UUID,
    payload: ReportingLineCloseRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("employee.lifecycle.manage", resource_type="REPORTING_LINE")
    ),
) -> ReportingLineOut:
    return await org_service.close_reporting_line(session, caller, reporting_line_id, payload)  # type: ignore[return-value]
