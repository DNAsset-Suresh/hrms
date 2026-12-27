"""District offices, Field Officers, Franchises & CRMS Persona Grants routes (H12)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import ConnectorBundle
from app.connectors.registry import get_connectors
from app.core.auth import CallerIdentity, get_caller_identity
from app.db.session import get_db
from app.pdp.dependencies import require_any_pdp
from app.pdp.engine import PdpDecisionResult
from app.schemas.districts import (
    AccessGrantOut,
    BranchDistrictCreate,
    BranchDistrictOut,
    CrmsDistrictOfficeOut,
    CrmsFieldOfficerOut,
    DistrictManagerAssignRequest,
    FranchiseAgreementActivateRequest,
    FranchiseAgreementCreate,
    FranchiseAgreementOut,
    FranchiseCreate,
    FranchiseDetailOut,
    FranchiseOut,
    FranchiseStatusUpdateRequest,
    FranchiseTerritoryCreate,
    FranchiseTerritoryOut,
    PersonaCatalogueOut,
    PersonaGrantCreate,
    PersonaRevokeRequest,
    WorkerLocationOut,
    WorkerLocationUpsert,
)
from app.services import organisation as dist_service

router = APIRouter(tags=["districts-and-crms"])


@router.post("/districts/mappings", response_model=BranchDistrictOut, status_code=status.HTTP_201_CREATED)
async def map_branch_district_route(
    payload: BranchDistrictCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("org.configure", "employee.lifecycle.manage"), resource_type="BRANCH_DISTRICT", domain="config")
    ),
) -> BranchDistrictOut:
    return await dist_service.map_branch_district(session, caller, payload)  # type: ignore[return-value]


@router.post("/districts/branches/{branch_id}/manager")
async def assign_district_manager_route(
    branch_id: UUID,
    payload: DistrictManagerAssignRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("org.configure", "employee.lifecycle.manage"), resource_type="BRANCH", domain="config")
    ),
) -> dict[str, str]:
    branch = await dist_service.assign_district_manager(
        session, branch_id, payload.branch_manager_position_id, company_id=caller.company_id
    )
    return {
        "branch_id": str(branch.branch_id),
        "branch_manager_position_id": str(branch.branch_manager_position_id),
    }


@router.put("/districts/field-officers/{employee_id}/base-location", response_model=WorkerLocationOut)
async def upsert_worker_location_route(
    employee_id: UUID,
    payload: WorkerLocationUpsert,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    connectors: ConnectorBundle = Depends(get_connectors),
) -> WorkerLocationOut:
    loc = await dist_service.upsert_worker_base_location(
        session, caller, employee_id, payload, connectors=connectors
    )
    return WorkerLocationOut(
        worker_location_id=loc.worker_location_id,
        employee_id=loc.employee_id,
        updated_by_user_id=loc.updated_by_user_id,
    )


@router.get("/districts/offices", response_model=list[CrmsDistrictOfficeOut])
async def list_crms_district_offices_route(
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("org.configure", "employee.directory.view", "employee.view", "branch.summary.view"),
            resource_type="BRANCH_DISTRICT",
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )
    ),
) -> list[CrmsDistrictOfficeOut]:
    return await dist_service.list_crms_district_offices(
        session, company_id=caller.company_id, limit=limit, offset=offset
    )


@router.get("/districts/field-officers", response_model=list[CrmsFieldOfficerOut])
async def list_available_field_officers_route(
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("employee.view", "employee.directory.view", "branch.summary.view"),
            resource_type="FIELD_OFFICER",
            sensitivity_class="PUBLIC_DIRECTORY",
        )
    ),
) -> list[CrmsFieldOfficerOut]:
    return await dist_service.list_available_field_officers(
        session, company_id=caller.company_id, limit=limit, offset=offset
    )


@router.get("/franchises", response_model=list[FranchiseDetailOut])
async def list_franchises_route(
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("org.configure", "employee.lifecycle.manage", "operational.kpi.manage", "employee.view"),
            resource_type="FRANCHISE",
            sensitivity_class="PUBLIC_DIRECTORY",
            domain="config",
        )
    ),
) -> list[FranchiseDetailOut]:
    return await dist_service.list_franchises(
        session, company_id=caller.company_id, limit=limit, offset=offset
    )


@router.post("/franchises", response_model=FranchiseOut, status_code=status.HTTP_201_CREATED)
async def create_franchise_route(
    payload: FranchiseCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("org.configure", "employee.lifecycle.manage", "operational.kpi.manage"),
            resource_type="FRANCHISE",
            domain="config",
        )
    ),
) -> FranchiseOut:
    return await dist_service.create_franchise(session, caller, payload)  # type: ignore[return-value]


@router.patch("/franchises/{franchise_id}/status", response_model=FranchiseOut)
async def update_franchise_status_route(
    franchise_id: UUID,
    payload: FranchiseStatusUpdateRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("org.configure", "employee.lifecycle.manage", "operational.kpi.manage"),
            resource_type="FRANCHISE",
            domain="config",
        )
    ),
) -> FranchiseOut:
    return await dist_service.update_franchise_status(
        session, franchise_id, payload.status, company_id=caller.company_id
    )  # type: ignore[return-value]


@router.get("/franchises/{franchise_id}/staff", response_model=list[CrmsFieldOfficerOut])
async def list_franchise_staff_route(
    franchise_id: UUID,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("employee.view", "employee.lifecycle.manage", "operational.kpi.manage"),
            resource_type="FRANCHISE_STAFF",
            sensitivity_class="PUBLIC_DIRECTORY",
        )
    ),
) -> list[CrmsFieldOfficerOut]:
    return await dist_service.list_franchise_staff(
        session, franchise_id, company_id=caller.company_id, limit=limit, offset=offset
    )


@router.post("/franchises/agreements", response_model=FranchiseAgreementOut, status_code=status.HTTP_201_CREATED)
async def create_franchise_agreement_route(
    payload: FranchiseAgreementCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("org.configure", "employee.lifecycle.manage", "operational.kpi.manage"),
            resource_type="FRANCHISE_AGREEMENT",
            domain="config",
        )
    ),
) -> FranchiseAgreementOut:
    return await dist_service.create_franchise_agreement(session, caller, payload)  # type: ignore[return-value]


@router.post("/franchises/agreements/{agreement_id}/activate", response_model=FranchiseAgreementOut)
async def activate_franchise_agreement_route(
    agreement_id: UUID,
    payload: FranchiseAgreementActivateRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("org.configure", "employee.lifecycle.manage", "operational.kpi.manage"),
            resource_type="FRANCHISE_AGREEMENT",
            domain="config",
        )
    ),
) -> FranchiseAgreementOut:
    return await dist_service.activate_franchise_agreement(
        session,
        agreement_id,
        agreement_document_id=payload.agreement_document_id,
        company_id=caller.company_id,
    )  # type: ignore[return-value]


@router.post("/franchises/agreements/{agreement_id}/end", response_model=FranchiseAgreementOut)
async def end_franchise_agreement_route(
    agreement_id: UUID,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("org.configure", "employee.lifecycle.manage", "operational.kpi.manage"),
            resource_type="FRANCHISE_AGREEMENT",
            domain="config",
        )
    ),
) -> FranchiseAgreementOut:
    return await dist_service.end_franchise_agreement(
        session, agreement_id, company_id=caller.company_id
    )  # type: ignore[return-value]


@router.post("/franchises/territories", response_model=FranchiseTerritoryOut, status_code=status.HTTP_201_CREATED)
async def add_franchise_territory_route(
    payload: FranchiseTerritoryCreate,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(
            ("org.configure", "employee.lifecycle.manage", "operational.kpi.manage"),
            resource_type="FRANCHISE_TERRITORY",
            domain="config",
        )
    ),
) -> FranchiseTerritoryOut:
    return await dist_service.add_franchise_territory(session, caller, payload)  # type: ignore[return-value]


@router.get("/crms-access/personas", response_model=list[PersonaCatalogueOut])
async def list_crms_personas_route(
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("user.administer", "role.mapping.manage", "employee.view"), resource_type="PERSONA_CATALOGUE", domain="governance")
    ),
) -> list[PersonaCatalogueOut]:
    return await dist_service.list_personas(session, limit=limit, offset=offset)  # type: ignore[return-value]


@router.get("/crms-access/grants", response_model=list[AccessGrantOut])
async def list_crms_access_grants_route(
    employee_id: UUID | None = None,
    active_only: bool = False,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("user.administer", "role.mapping.manage", "employee.view"), resource_type="CRMS_ACCESS_GRANT", domain="governance")
    ),
) -> list[AccessGrantOut]:
    return await dist_service.list_access_grants(
        session,
        company_id=caller.company_id,
        employee_id=employee_id,
        active_only=active_only,
        limit=limit,
        offset=offset,
    )


@router.post("/crms-access/grants", response_model=AccessGrantOut, status_code=status.HTTP_201_CREATED)
async def grant_crms_persona_route(
    payload: PersonaGrantCreate,
    response: Response,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    connectors: ConnectorBundle = Depends(get_connectors),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("user.administer", "role.mapping.manage", "employee.view"), resource_type="CRMS_ACCESS_GRANT", domain="governance")
    ),
) -> AccessGrantOut:
    created = await dist_service.grant_crms_persona(session, caller, payload, connectors=connectors)
    response.headers["Location"] = "/api/v1/crms-access/grants"
    return created


@router.post("/crms-access/grants/{grant_id}/revoke", response_model=AccessGrantOut)
async def revoke_crms_persona_route(
    grant_id: UUID,
    payload: PersonaRevokeRequest,
    caller: CallerIdentity = Depends(get_caller_identity),
    session: AsyncSession = Depends(get_db),
    connectors: ConnectorBundle = Depends(get_connectors),
    _pdp: PdpDecisionResult = Depends(
        require_any_pdp(("user.administer", "role.mapping.manage", "employee.lifecycle.manage"), resource_type="CRMS_ACCESS_GRANT", domain="governance")
    ),
) -> AccessGrantOut:
    return await dist_service.revoke_crms_persona(
        session, caller, grant_id, payload.reason, connectors=connectors
    )
