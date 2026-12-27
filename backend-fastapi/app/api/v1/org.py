"""Organisation structure, companies, Head Office, branches & org chart API routes."""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import ConnectorBundle
from app.connectors.registry import get_connectors
from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp, require_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.org import (
    BranchCloseRequest,
    BranchCreate,
    BranchOut,
    BranchStatus,
    BranchUpdate,
    CompanyCreate,
    CompanyOut,
    CompanyStructureOut,
    CompanyUpdate,
    OrgChartResponse,
    SharedOfficeCreate,
    SharedOfficeOut,
)
from app.services import organisation as org_service

router = APIRouter(prefix="/org", tags=["organisation"])

_COMPANY_READ_ACTIONS = ("org.configure", "employee.directory.view", "employee.view")
_BRANCH_READ_ACTIONS = (
    "org.configure",
    "employee.directory.view",
    "employee.view",
    "branch.summary.view",
)


@router.post("/companies", response_model=CompanyOut, status_code=status.HTTP_201_CREATED)
async def create_company_route(
    payload: CompanyCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    connectors: ConnectorBundle = Depends(get_connectors),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("org.configure", resource_type="COMPANY", domain="config")
    ),
) -> CompanyOut:
    company = await org_service.create_company(session, caller, payload, connectors=connectors)
    response.headers["Location"] = f"/api/v1/org/companies/{company.company_id}"
    return company  # type: ignore[return-value]


@router.get("/companies", response_model=list[CompanyOut])
async def list_companies_route(
    all_companies: bool = False,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            _COMPANY_READ_ACTIONS,
            resource_type="COMPANY",
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )
    ),
) -> list[CompanyOut]:
    everyone = all_companies and org_service.can_set_up_any_company(caller)
    return await org_service.list_companies(
        session,
        company_id=None if everyone else caller.company_id,
        first_company_id=caller.company_id,
        limit=limit,
        offset=offset,
    )  # type: ignore[return-value]


@router.get("/companies/{company_id}", response_model=CompanyOut)
async def get_company_route(
    company_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            _COMPANY_READ_ACTIONS,
            resource_type="COMPANY",
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )
    ),
) -> CompanyOut:
    return await org_service.get_company(session, caller, company_id)  # type: ignore[return-value]


@router.patch("/companies/{company_id}", response_model=CompanyOut)
async def update_company_route(
    company_id: UUID,
    payload: CompanyUpdate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("org.configure", resource_type="COMPANY", domain="config")
    ),
) -> CompanyOut:
    return await org_service.update_company(session, caller, company_id, payload)  # type: ignore[return-value]


@router.get("/companies/{company_id}/structure", response_model=CompanyStructureOut)
async def get_company_structure_route(
    company_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            (*_BRANCH_READ_ACTIONS, "org.performance.view"),
            resource_type="COMPANY",
            sensitivity_class="PUBLIC_DIRECTORY",
            aggregation_level="consolidated",
            domain="config",
            scope_from_caller=True,
        )
    ),
) -> CompanyStructureOut:
    return await org_service.get_company_structure(session, caller, company_id)


@router.post("/branches", response_model=BranchOut, status_code=status.HTTP_201_CREATED)
async def create_branch_route(
    payload: BranchCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    connectors: ConnectorBundle = Depends(get_connectors),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("org.configure", resource_type="BRANCH", domain="config")
    ),
) -> BranchOut:
    branch = await org_service.create_branch(session, caller, payload, connectors=connectors)
    response.headers["Location"] = f"/api/v1/org/branches/{branch.branch_id}"
    return branch  # type: ignore[return-value]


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
    branch_status: BranchStatus | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            _BRANCH_READ_ACTIONS,
            resource_type="BRANCH",
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )
    ),
) -> list[BranchOut]:
    target_company_id = org_service.resolve_setup_company(caller, company_id)
    allowed_branches = (
        caller.assigned_branch_ids
        if not org_service.is_company_wide_directory_viewer(caller) and "BRANCH_MANAGER" in caller.roles
        else None
    )
    return await org_service.list_branches(
        session,
        target_company_id,
        branch_status=branch_status,
        allowed_branch_ids=allowed_branches,
        limit=limit,
        offset=offset,
    )  # type: ignore[return-value]


@router.get("/branches/{branch_id}", response_model=BranchOut)
async def get_branch_route(
    branch_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            _BRANCH_READ_ACTIONS,
            resource_type="BRANCH",
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
            scope_from_caller=True,
        )
    ),
) -> BranchOut:
    return await org_service.get_branch(session, caller, branch_id)  # type: ignore[return-value]


@router.patch("/branches/{branch_id}", response_model=BranchOut)
async def update_branch_route(
    branch_id: UUID,
    payload: BranchUpdate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    connectors: ConnectorBundle = Depends(get_connectors),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("org.configure", resource_type="BRANCH", domain="config")
    ),
) -> BranchOut:
    return await org_service.update_branch(
        session, caller, branch_id, payload, connectors=connectors
    )  # type: ignore[return-value]


@router.get("/shared-offices", response_model=list[SharedOfficeOut])
async def list_shared_offices_route(
    company_id: UUID | None = None,
    active_only: bool = True,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    connectors: ConnectorBundle = Depends(get_connectors),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            _COMPANY_READ_ACTIONS,
            resource_type="SHARED_OFFICE",
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )
    ),
) -> list[SharedOfficeOut]:
    return await org_service.list_shared_offices_with_mapping(
        session, caller, company_id=company_id, active_only=active_only, connectors=connectors
    )


@router.post("/shared-offices", response_model=SharedOfficeOut, status_code=status.HTTP_201_CREATED)
async def request_shared_office_route(
    payload: SharedOfficeCreate,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    connectors: ConnectorBundle = Depends(get_connectors),
    _pdp: PdpDecisionResult = Depends(
        require_pdp("org.configure", resource_type="SHARED_OFFICE", domain="config")
    ),
) -> SharedOfficeOut:
    return await org_service.request_shared_office(
        session, caller, payload, idempotency_key=idempotency_key, connectors=connectors
    )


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
