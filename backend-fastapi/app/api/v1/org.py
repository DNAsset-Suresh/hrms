"""Organisation structure, reporting lines, and org chart API routes (HR-SCR-01..03)."""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp, require_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.org import (
    BranchCloseRequest,
    BranchCreate,
    BranchOut,
    CompanyCreate,
    CompanyOut,
    DepartmentCreate,
    DepartmentOut,
    DesignationCreate,
    DesignationOut,
    GradeCreate,
    GradeOut,
    OrgChartResponse,
    PositionCreate,
    PositionOut,
    PositionStatus,
    ReportingLineCloseRequest,
    ReportingLineCreate,
    ReportingLineOut,
    TeamCreate,
    TeamOut,
)
from app.services import organisation as org_service

router = APIRouter(prefix="/org", tags=["organisation"])


@router.post("/companies", response_model=CompanyOut, status_code=status.HTTP_201_CREATED)
async def create_company_route(
    payload: CompanyCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("org.configure", resource_type="COMPANY", domain="config")
    ),
) -> CompanyOut:
    return await org_service.create_company(session, caller, payload)  # type: ignore[return-value]


@router.get("/companies", response_model=list[CompanyOut])
async def list_companies_route(
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("org.configure", "employee.directory.view", "employee.view"),
            resource_type="COMPANY",
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )
    ),
) -> list[CompanyOut]:
    return await org_service.list_companies(session, limit=limit, offset=offset)  # type: ignore[return-value]


@router.post("/branches", response_model=BranchOut, status_code=status.HTTP_201_CREATED)
async def create_branch_route(
    payload: BranchCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("org.configure", resource_type="BRANCH", domain="config")
    ),
) -> BranchOut:
    return await org_service.create_branch(session, caller, payload)  # type: ignore[return-value]


@router.post("/branches/{branch_id}/close", response_model=BranchOut)
async def close_branch_route(
    branch_id: UUID,
    payload: BranchCloseRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("org.configure", resource_type="BRANCH", domain="config")
    ),
) -> BranchOut:
    return await org_service.close_branch(session, caller, branch_id, payload.closed_on)  # type: ignore[return-value]


@router.get("/branches", response_model=list[BranchOut])
async def list_branches_route(
    company_id: UUID | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("org.configure", "employee.directory.view", "employee.view", "branch.summary.view"),
            resource_type="BRANCH",
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )
    ),
) -> list[BranchOut]:
    return await org_service.list_branches(
        session, company_id or caller.company_id, limit=limit, offset=offset
    )  # type: ignore[return-value]


@router.post("/departments", response_model=DepartmentOut, status_code=status.HTTP_201_CREATED)
async def create_department_route(
    payload: DepartmentCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("org.configure", resource_type="DEPARTMENT", domain="config")
    ),
) -> DepartmentOut:
    return await org_service.create_department(session, caller, payload)  # type: ignore[return-value]


@router.get("/departments", response_model=list[DepartmentOut])
async def list_departments_route(
    branch_id: UUID | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("org.configure", "employee.directory.view", "employee.view"),
            resource_type="DEPARTMENT",
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )
    ),
) -> list[DepartmentOut]:
    return await org_service.list_departments(
        session, branch_id, company_id=caller.company_id, limit=limit, offset=offset
    )  # type: ignore[return-value]


@router.post("/teams", response_model=TeamOut, status_code=status.HTTP_201_CREATED)
async def create_team_route(
    payload: TeamCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("org.configure", resource_type="TEAM", domain="config")
    ),
) -> TeamOut:
    return await org_service.create_team(session, caller, payload)  # type: ignore[return-value]


@router.get("/teams", response_model=list[TeamOut])
async def list_teams_route(
    department_id: UUID | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("org.configure", "employee.directory.view", "employee.view", "team.view"),
            resource_type="TEAM",
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )
    ),
) -> list[TeamOut]:
    return await org_service.list_teams(
        session, company_id=caller.company_id, department_id=department_id, limit=limit, offset=offset
    )  # type: ignore[return-value]


@router.post("/designations", response_model=DesignationOut, status_code=status.HTTP_201_CREATED)
async def create_designation_route(
    payload: DesignationCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("org.configure", resource_type="DESIGNATION", domain="config")
    ),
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
            ("org.configure", "employee.directory.view", "employee.view"),
            resource_type="DESIGNATION",
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )
    ),
) -> list[DesignationOut]:
    return await org_service.list_designations(
        session, company_id or caller.company_id, limit=limit, offset=offset
    )  # type: ignore[return-value]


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
    return await org_service.list_grades(
        session, caller, company_id or caller.company_id, limit=limit, offset=offset
    )


@router.post("/positions", response_model=PositionOut, status_code=status.HTTP_201_CREATED)
async def create_position_route(
    payload: PositionCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("org.configure", "employee.lifecycle.manage"), resource_type="POSITION", domain="config")
    ),
) -> PositionOut:
    return await org_service.create_position(session, caller, payload)  # type: ignore[return-value]


@router.get("/positions", response_model=list[PositionOut])
async def list_positions_route(
    branch_id: UUID | None = None,
    department_id: UUID | None = None,
    position_status: PositionStatus | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("org.configure", "employee.directory.view", "employee.view", "recruitment.manage"),
            resource_type="POSITION",
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )
    ),
) -> list[PositionOut]:
    return await org_service.list_positions(
        session,
        company_id=caller.company_id,
        branch_id=branch_id,
        department_id=department_id,
        position_status=position_status,
        limit=limit,
        offset=offset,
    )  # type: ignore[return-value]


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


@router.get("/chart", response_model=OrgChartResponse)
async def get_org_chart_route(
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("employee.directory.view", "employee.view", "org.performance.view", "org.configure"),
            resource_type="ORG_CHART",
            sensitivity_class="PUBLIC_DIRECTORY",
            aggregation_level="consolidated",
        )
    ),
) -> OrgChartResponse:
    return await org_service.get_org_chart(session, caller)


@router.get("/chart/export")
async def export_org_chart_route(
    export_format: Literal["json", "csv", "svg"] = Query(default="json", alias="format"),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("employee.directory.view", "employee.view", "org.performance.view", "org.configure"),
            resource_type="ORG_CHART",
            sensitivity_class="PUBLIC_DIRECTORY",
            aggregation_level="consolidated",
        )
    ),
) -> Response:
    """Download ABAC-filtered org chart as JSON, formula-safe CSV, or SVG."""
    content, media_type, filename = await org_service.export_org_chart(
        session, caller, export_format=export_format
    )
    return Response(
        content=content,
        media_type=media_type,
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-Content-Type-Options": "nosniff",
        },
    )
