"""Submodule B3.4b — Franchises, signed agreements, exclusive territories & staff (Module H12)."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h1_org import HrCompanies
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h12_district import (
    FranchiseAgreements,
    FranchiseTerritories,
    HrBranchDistricts,
    HrFranchises,
)
from app.schemas.districts import (
    CrmsFieldOfficerOut,
    FranchiseAgreementCreate,
    FranchiseAgreementOut,
    FranchiseCreate,
    FranchiseDetailOut,
    FranchiseTerritoryCreate,
    FranchiseTerritoryOut,
)
from app.services.outbox import enqueue_outbox_event


# @nist ac-3 "Enforce caller organisation boundary across franchise & agreement operations"
async def _resolve_caller_org_id(session: AsyncSession, company_id: UUID) -> UUID:
    org_id = (
        await session.execute(
            select(HrCompanies.organisation_id).where(HrCompanies.company_id == company_id)
        )
    ).scalar_one_or_none()
    if org_id is None:
        raise NotFoundError("Company")
    return org_id


def assert_agreement_activatable(
    *, agreement_document_id: UUID | None, target_status: str
) -> None:
    """Block activating a franchise agreement without signed document XREF (HR-FR-058)."""
    if target_status == "ACTIVE" and agreement_document_id is None:
        raise ValidationAppError("Franchise agreement requires signed agreement_document_id to become ACTIVE.")


def check_exclusive_territory_conflict(
    *, district_code: str, is_exclusive: bool, has_active_exclusive: bool
) -> None:
    """Reject exclusive territory mapping when an active/draft exclusive agreement holds the district."""
    if is_exclusive and has_active_exclusive:
        raise ConflictError(f"District {district_code} already has an exclusive franchise territory.")


async def create_franchise(
    session: AsyncSession, caller: CallerIdentity, payload: FranchiseCreate
) -> HrFranchises:
    """Create a franchise partner and emit FranchiseChanged outbox event."""
    caller_org_id = await _resolve_caller_org_id(session, caller.company_id)
    if payload.organisation_id != caller_org_id:
        raise ForbiddenError(
            "Cannot create a franchise for another organisation.",
            code="TENANT_MISMATCH",
        )
    franchise = HrFranchises(
        organisation_id=payload.organisation_id,
        franchise_name=payload.franchise_name,
        status=payload.status,
        created_by_user_id=caller.user_id,
    )
    session.add(franchise)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="FRANCHISE",
        aggregate_id=franchise.franchise_id,
        event_type="FranchiseChanged",
        payload={"franchise_id": franchise.franchise_id, "status": franchise.status},
    )
    await session.commit()
    await session.refresh(franchise)
    return franchise


async def create_franchise_agreement(
    session: AsyncSession, caller: CallerIdentity, payload: FranchiseAgreementCreate
) -> FranchiseAgreements:
    """Create a franchise agreement requiring an agreement document XREF."""
    assert_agreement_activatable(
        agreement_document_id=payload.agreement_document_id,
        target_status=payload.status,
    )
    if payload.agreement_document_id is None:
        raise ValidationAppError("Franchise agreement requires agreement_document_id.")

    caller_org_id = await _resolve_caller_org_id(session, caller.company_id)
    owned = (
        await session.execute(
            select(HrFranchises.franchise_id).where(
                HrFranchises.franchise_id == payload.franchise_id,
                HrFranchises.organisation_id == caller_org_id,
            )
        )
    ).scalar_one_or_none()
    if owned is None:
        raise NotFoundError("Franchise")

    agreement = FranchiseAgreements(
        franchise_id=payload.franchise_id,
        agreement_document_id=payload.agreement_document_id,
        valid_from=payload.valid_from,
        valid_to=payload.valid_to,
        status=payload.status,
        created_by_user_id=caller.user_id,
    )
    session.add(agreement)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="FRANCHISE_AGREEMENT",
        aggregate_id=agreement.franchise_agreement_id,
        event_type="FranchiseChanged",
        payload={"franchise_id": agreement.franchise_id, "agreement_status": agreement.status},
    )
    await session.commit()
    await session.refresh(agreement)
    return agreement


async def _assert_exclusive_territory_free(session: AsyncSession, district_code: str) -> None:
    conflict = (
        await session.execute(
            select(FranchiseTerritories.franchise_territory_id)
            .join(
                FranchiseAgreements,
                FranchiseAgreements.franchise_agreement_id == FranchiseTerritories.franchise_agreement_id,
            )
            .where(
                FranchiseTerritories.district_code == district_code,
                FranchiseTerritories.is_exclusive.is_(True),
                FranchiseAgreements.status != "ENDED",
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    check_exclusive_territory_conflict(
        district_code=district_code,
        is_exclusive=True,
        has_active_exclusive=conflict is not None,
    )


async def add_franchise_territory(
    session: AsyncSession, caller: CallerIdentity, payload: FranchiseTerritoryCreate
) -> FranchiseTerritories:
    """Attach a district territory to an active/draft franchise agreement."""
    caller_org_id = await _resolve_caller_org_id(session, caller.company_id)
    agreement = (
        await session.execute(
            select(FranchiseAgreements)
            .join(HrFranchises, HrFranchises.franchise_id == FranchiseAgreements.franchise_id)
            .where(
                FranchiseAgreements.franchise_agreement_id == payload.franchise_agreement_id,
                HrFranchises.organisation_id == caller_org_id,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if agreement is None:
        raise NotFoundError("Franchise agreement")
    if agreement.status == "ENDED":
        raise ConflictError("Cannot add territory to an ENDED franchise agreement.")

    code = payload.district_code.strip().upper()
    if payload.is_exclusive:
        await _assert_exclusive_territory_free(session, code)

    territory = FranchiseTerritories(
        franchise_agreement_id=payload.franchise_agreement_id,
        district_code=code,
        is_exclusive=payload.is_exclusive,
        created_by_user_id=caller.user_id,
    )
    session.add(territory)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="FRANCHISE_TERRITORY",
        aggregate_id=territory.franchise_territory_id,
        event_type="FranchiseChanged",
        payload={
            "franchise_id": agreement.franchise_id,
            "franchise_agreement_id": agreement.franchise_agreement_id,
            "district_code": code,
            "is_exclusive": payload.is_exclusive,
        },
    )
    await session.commit()
    await session.refresh(territory)
    return territory


def _build_franchise_details(
    franchises: list[HrFranchises],
    agreements: list[FranchiseAgreements],
    territories: list[FranchiseTerritories],
) -> list[FranchiseDetailOut]:
    ag_by_fr: dict[UUID, list[FranchiseAgreements]] = {}
    ag_ids_by_fr: dict[UUID, set[UUID]] = {}
    for ag in agreements:
        ag_by_fr.setdefault(ag.franchise_id, []).append(ag)
        ag_ids_by_fr.setdefault(ag.franchise_id, set()).add(ag.franchise_agreement_id)

    return [
        FranchiseDetailOut(
            franchise_id=fr.franchise_id,
            organisation_id=fr.organisation_id,
            franchise_name=fr.franchise_name,
            status=fr.status,
            agreements=[FranchiseAgreementOut.model_validate(a) for a in ag_by_fr.get(fr.franchise_id, [])],
            territories=[
                FranchiseTerritoryOut.model_validate(t)
                for t in territories
                if t.franchise_agreement_id in ag_ids_by_fr.get(fr.franchise_id, set())
            ],
        )
        for fr in franchises
    ]


async def list_franchises(
    session: AsyncSession,
    *,
    company_id: UUID | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[FranchiseDetailOut]:
    """List franchises scoped to caller organisation with linked agreements and territories."""
    stmt = select(HrFranchises).order_by(HrFranchises.franchise_name.asc())
    if company_id is not None:
        caller_org_id = await _resolve_caller_org_id(session, company_id)
        stmt = stmt.where(HrFranchises.organisation_id == caller_org_id)
    franchises = list(
        (await session.execute(stmt.limit(limit).offset(offset))).scalars().all()
    )
    if not franchises:
        return []

    fr_ids = [fr.franchise_id for fr in franchises]
    agreements = list(
        (await session.execute(select(FranchiseAgreements).where(FranchiseAgreements.franchise_id.in_(fr_ids))))
        .scalars()
        .all()
    )
    ag_ids = [ag.franchise_agreement_id for ag in agreements]
    territories = (
        list(
            (await session.execute(select(FranchiseTerritories).where(FranchiseTerritories.franchise_agreement_id.in_(ag_ids))))
            .scalars()
            .all()
        )
        if ag_ids
        else []
    )
    return _build_franchise_details(franchises, agreements, territories)


async def update_franchise_status(
    session: AsyncSession,
    franchise_id: UUID,
    status: str,
    *,
    company_id: UUID | None = None,
) -> HrFranchises:
    """Update franchise lifecycle status and emit FranchiseChanged (Flow #21)."""
    stmt = select(HrFranchises).where(HrFranchises.franchise_id == franchise_id).with_for_update()
    if company_id is not None:
        caller_org_id = await _resolve_caller_org_id(session, company_id)
        stmt = stmt.where(HrFranchises.organisation_id == caller_org_id)
    franchise = (await session.execute(stmt)).scalar_one_or_none()
    if franchise is None:
        raise NotFoundError("Franchise")

    franchise.status = status
    enqueue_outbox_event(
        session,
        aggregate_type="FRANCHISE",
        aggregate_id=franchise.franchise_id,
        event_type="FranchiseChanged",
        payload={"franchise_id": franchise.franchise_id, "status": franchise.status},
    )
    await session.commit()
    await session.refresh(franchise)
    return franchise


async def activate_franchise_agreement(
    session: AsyncSession,
    agreement_id: UUID,
    *,
    agreement_document_id: UUID | None = None,
    company_id: UUID | None = None,
) -> FranchiseAgreements:
    """Activate a DRAFT franchise agreement after verifying signed document XREF."""
    stmt = select(FranchiseAgreements).where(
        FranchiseAgreements.franchise_agreement_id == agreement_id
    ).with_for_update()
    if company_id is not None:
        caller_org_id = await _resolve_caller_org_id(session, company_id)
        stmt = stmt.join(
            HrFranchises, HrFranchises.franchise_id == FranchiseAgreements.franchise_id
        ).where(HrFranchises.organisation_id == caller_org_id)
    agreement = (await session.execute(stmt)).scalar_one_or_none()
    if agreement is None:
        raise NotFoundError("Franchise agreement")
    if agreement.status == "ENDED":
        raise ConflictError("Cannot reactivate an ENDED franchise agreement.")

    effective_doc_id = agreement_document_id or agreement.agreement_document_id
    assert_agreement_activatable(agreement_document_id=effective_doc_id, target_status="ACTIVE")
    agreement.agreement_document_id = effective_doc_id
    agreement.status = "ACTIVE"
    enqueue_outbox_event(
        session,
        aggregate_type="FRANCHISE_AGREEMENT",
        aggregate_id=agreement.franchise_agreement_id,
        event_type="FranchiseChanged",
        payload={
            "franchise_id": agreement.franchise_id,
            "franchise_agreement_id": agreement.franchise_agreement_id,
            "agreement_status": "ACTIVE",
        },
    )
    await session.commit()
    await session.refresh(agreement)
    return agreement


async def end_franchise_agreement(
    session: AsyncSession, agreement_id: UUID, *, company_id: UUID | None = None
) -> FranchiseAgreements:
    """End a franchise agreement, freeing exclusive territories and notifying FMS."""
    stmt = select(FranchiseAgreements).where(
        FranchiseAgreements.franchise_agreement_id == agreement_id
    ).with_for_update()
    if company_id is not None:
        caller_org_id = await _resolve_caller_org_id(session, company_id)
        stmt = stmt.join(
            HrFranchises, HrFranchises.franchise_id == FranchiseAgreements.franchise_id
        ).where(HrFranchises.organisation_id == caller_org_id)
    agreement = (await session.execute(stmt)).scalar_one_or_none()
    if agreement is None:
        raise NotFoundError("Franchise agreement")

    agreement.status = "ENDED"
    enqueue_outbox_event(
        session,
        aggregate_type="FRANCHISE_AGREEMENT",
        aggregate_id=agreement.franchise_agreement_id,
        event_type="FranchiseChanged",
        payload={
            "franchise_id": agreement.franchise_id,
            "franchise_agreement_id": agreement.franchise_agreement_id,
            "agreement_status": "ENDED",
        },
    )
    await session.commit()
    await session.refresh(agreement)
    return agreement


def _franchise_staff_query(franchise_id: UUID, company_id: UUID | None):
    stmt = (
        select(
            HrEmployees.employee_id,
            HrEmployees.employee_number,
            HrEmployees.first_name,
            HrEmployees.last_name,
            HrEmployees.employment_type,
            HrEmployeeAssignments.branch_id,
        )
        .join(
            HrEmployeeAssignments,
            (HrEmployeeAssignments.employee_id == HrEmployees.employee_id)
            & (HrEmployeeAssignments.is_primary.is_(True))
            & (HrEmployeeAssignments.valid_until.is_(None)),
        )
        .join(
            HrBranchDistricts,
            (HrBranchDistricts.branch_id == HrEmployeeAssignments.branch_id)
            & (HrBranchDistricts.is_active.is_(True)),
        )
        .join(FranchiseTerritories, FranchiseTerritories.district_code == HrBranchDistricts.district_code)
        .join(
            FranchiseAgreements,
            (FranchiseAgreements.franchise_agreement_id == FranchiseTerritories.franchise_agreement_id)
            & (FranchiseAgreements.franchise_id == franchise_id)
            & (FranchiseAgreements.status != "ENDED"),
        )
        .where(
            HrEmployees.employee_status == "ACTIVE",
            HrEmployees.employment_type == "FRANCHISE_STAFF",
        )
        .order_by(HrEmployees.employee_number.asc())
    )
    if company_id is not None:
        stmt = stmt.where(HrEmployees.company_id == company_id)
    return stmt


async def list_franchise_staff(
    session: AsyncSession,
    franchise_id: UUID,
    *,
    company_id: UUID | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[CrmsFieldOfficerOut]:
    """List active FRANCHISE_STAFF workers mapped to a franchise's territory districts."""
    stmt = select(HrFranchises.franchise_id).where(HrFranchises.franchise_id == franchise_id)
    if company_id is not None:
        caller_org_id = await _resolve_caller_org_id(session, company_id)
        stmt = stmt.where(HrFranchises.organisation_id == caller_org_id)
    franchise = (await session.execute(stmt)).scalar_one_or_none()
    if franchise is None:
        raise NotFoundError("Franchise")

    rows = (await session.execute(_franchise_staff_query(franchise_id, company_id).limit(limit).offset(offset))).all()
    return [
        CrmsFieldOfficerOut(
            employee_id=r.employee_id,
            employee_number=r.employee_number,
            display_name=f"{r.first_name} {r.last_name or ''}".strip(),
            employment_type=r.employment_type,
            branch_id=r.branch_id,
            available_today=True,
        )
        for r in rows
    ]
