"""Domain services for Module H12 – District Offices, Franchises & CRMS Personas."""

from __future__ import annotations

from datetime import date, datetime, timezone
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h1_org import HrBoardMembers, HrBranches, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h6_leave import HrLeaveRequests
from app.models.h12_district import (
    FranchiseAgreements,
    FranchiseTerritories,
    HrAccessGrants,
    HrBranchDistricts,
    HrFranchises,
    HrPersonaCatalogue,
    HrWorkerLocations,
)
from app.schemas.districts import (
    AccessGrantOut,
    BranchDistrictCreate,
    CrmsDistrictOfficeOut,
    CrmsFieldOfficerOut,
    FranchiseAgreementCreate,
    FranchiseAgreementOut,
    FranchiseCreate,
    FranchiseDetailOut,
    FranchiseTerritoryCreate,
    FranchiseTerritoryOut,
    PersonaGrantCreate,
    WorkerLocationUpsert,
)
from app.services.outbox import enqueue_outbox_event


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


def assert_persona_grant_authorized(
    caller: CallerIdentity,
    *,
    grantable_by: list[str],
    scope_type: str,
    scope_office_id: UUID | None,
    caller_department_code: str | None,
) -> None:
    """Enforce HR-FR-061 grantable_by authority (System Admin vs Department Admin)."""
    if scope_type == "DISTRICT" and scope_office_id is None:
        raise ValidationAppError("DISTRICT-scoped personas require scope_office_id.")

    if "OVERALL_ADMIN" in caller.roles and "SYSTEM_ADMIN" in grantable_by:
        return

    if "DEPARTMENT_HEAD" in caller.roles or "DEPARTMENT_MANAGER" in caller.roles:
        if not caller_department_code:
            raise ForbiddenError("Department admin must specify caller_department_code.")
        dept_token = f"DEPARTMENT_ADMIN:{caller_department_code.strip().upper()}"
        if dept_token not in grantable_by:
            raise ForbiddenError(f"Department '{caller_department_code}' cannot grant this CRMS persona.")
        if scope_office_id is not None and caller.assigned_branch_ids and scope_office_id not in caller.assigned_branch_ids:
            raise ForbiddenError("Department admin cannot grant district access outside assigned branch scope.")
        return

    raise ForbiddenError("Caller lacks authority to grant this CRMS persona.")


async def map_branch_district(
    session: AsyncSession, caller: CallerIdentity, payload: BranchDistrictCreate
) -> HrBranchDistricts:
    code = payload.district_code.strip().upper()
    if payload.is_active:
        existing_active = (
            await session.execute(
                select(HrBranchDistricts).where(
                    HrBranchDistricts.district_code == code,
                    HrBranchDistricts.is_active.is_(True),
                )
            )
        ).scalar_one_or_none()
        if existing_active is not None:
            raise ConflictError(f"District {code} is already mapped to an active office.")

    row = HrBranchDistricts(
        branch_id=payload.branch_id,
        district_code=code,
        is_active=payload.is_active,
        created_by_user_id=caller.user_id,
    )
    session.add(row)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="BRANCH_DISTRICT",
        aggregate_id=row.branch_district_id,
        event_type="BranchChanged",
        payload={"branch_id": row.branch_id, "district_code": row.district_code, "is_active": row.is_active},
    )
    await session.commit()
    await session.refresh(row)
    return row


async def assign_district_manager(
    session: AsyncSession, branch_id: UUID, position_id: UUID
) -> HrBranches:
    branch = (
        await session.execute(select(HrBranches).where(HrBranches.branch_id == branch_id))
    ).scalar_one_or_none()
    if branch is None:
        raise NotFoundError("Branch")

    branch.branch_manager_position_id = position_id
    enqueue_outbox_event(
        session,
        aggregate_type="BRANCH",
        aggregate_id=branch.branch_id,
        event_type="BranchChanged",
        payload={
            "branch_id": branch.branch_id,
            "branch_manager_position_id": position_id,
            "branch_status": branch.branch_status,
        },
    )
    await session.commit()
    await session.refresh(branch)
    return branch


async def upsert_worker_base_location(
    session: AsyncSession,
    caller: CallerIdentity,
    employee_id: UUID,
    payload: WorkerLocationUpsert,
) -> HrWorkerLocations:
    emp = (
        await session.execute(select(HrEmployees).where(HrEmployees.employee_id == employee_id))
    ).scalar_one_or_none()
    if emp is None:
        raise NotFoundError("Employee")

    existing = (
        await session.execute(
            select(HrWorkerLocations).where(HrWorkerLocations.employee_id == employee_id)
        )
    ).scalar_one_or_none()
    wkt_point = f"SRID=4326;POINT({payload.longitude} {payload.latitude})"
    if existing is not None:
        existing.base_location = wkt_point
        existing.updated_by_user_id = caller.user_id
        loc = existing
    else:
        loc = HrWorkerLocations(
            employee_id=employee_id,
            base_location=wkt_point,
            updated_by_user_id=caller.user_id,
            created_by_user_id=caller.user_id,
        )
        session.add(loc)

    enqueue_outbox_event(
        session,
        aggregate_type="EMPLOYEE",
        aggregate_id=employee_id,
        event_type="EmployeeAssignmentChanged",
        payload={"employee_id": employee_id, "location_updated": True},
    )
    await session.commit()
    await session.refresh(loc)
    return loc


async def list_crms_district_offices(session: AsyncSession) -> list[CrmsDistrictOfficeOut]:
    rows = (
        await session.execute(
            select(
                HrBranchDistricts.district_code,
                HrBranches.branch_id,
                HrBranches.office_id,
                HrBranches.branch_code,
                HrBranches.branch_name,
                HrBranches.branch_manager_position_id,
            )
            .join(HrBranches, HrBranches.branch_id == HrBranchDistricts.branch_id)
            .where(HrBranchDistricts.is_active.is_(True), HrBranches.branch_status == "ACTIVE")
        )
    ).all()
    return [
        CrmsDistrictOfficeOut(
            district_code=r.district_code,
            branch_id=r.branch_id,
            office_id=r.office_id,
            branch_code=r.branch_code,
            branch_name=r.branch_name,
            branch_manager_position_id=r.branch_manager_position_id,
        )
        for r in rows
    ]


async def list_available_field_officers(
    session: AsyncSession, *, today: date | None = None
) -> list[CrmsFieldOfficerOut]:
    """Return active Field Officers excluding employees on approved leave today (HR-FR-057)."""
    ref = today or date.today()
    on_leave_ids = set(
        (
            await session.execute(
                select(HrLeaveRequests.employee_id).where(
                    HrLeaveRequests.request_status == "APPROVED",
                    HrLeaveRequests.from_date <= ref,
                    HrLeaveRequests.to_date >= ref,
                )
            )
        )
        .scalars()
        .all()
    )

    rows = (
        await session.execute(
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
            .join(HrDesignations, HrDesignations.designation_id == HrEmployeeAssignments.designation_id)
            .where(
                HrEmployees.employee_status == "ACTIVE",
                HrDesignations.designation_code.in_(["FIELD_OFFICER", "SITE_INSPECTION_OFFICER"]),
            )
        )
    ).all()
    return [
        CrmsFieldOfficerOut(
            employee_id=r.employee_id,
            employee_number=r.employee_number,
            display_name=f"{r.first_name} {r.last_name or ''}".strip(),
            employment_type=r.employment_type,
            branch_id=r.branch_id,
            available_today=r.employee_id not in on_leave_ids,
        )
        for r in rows
        if r.employee_id not in on_leave_ids
    ]


async def create_franchise(
    session: AsyncSession, caller: CallerIdentity, payload: FranchiseCreate
) -> HrFranchises:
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
    assert_agreement_activatable(
        agreement_document_id=payload.agreement_document_id,
        target_status=payload.status,
    )
    assert payload.agreement_document_id is not None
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


async def add_franchise_territory(
    session: AsyncSession, caller: CallerIdentity, payload: FranchiseTerritoryCreate
) -> FranchiseTerritories:
    agreement = (
        await session.execute(
            select(FranchiseAgreements).where(
                FranchiseAgreements.franchise_agreement_id == payload.franchise_agreement_id
            )
        )
    ).scalar_one_or_none()
    if agreement is None:
        raise NotFoundError("Franchise agreement")
    if agreement.status == "ENDED":
        raise ConflictError("Cannot add territory to an ENDED franchise agreement.")

    code = payload.district_code.strip().upper()
    if payload.is_exclusive:
        conflict = (
            await session.execute(
                select(FranchiseTerritories.franchise_territory_id)
                .join(
                    FranchiseAgreements,
                    FranchiseAgreements.franchise_agreement_id == FranchiseTerritories.franchise_agreement_id,
                )
                .where(
                    FranchiseTerritories.district_code == code,
                    FranchiseTerritories.is_exclusive.is_(True),
                    FranchiseAgreements.status != "ENDED",
                )
            )
        ).scalar_one_or_none()
        check_exclusive_territory_conflict(
            district_code=code,
            is_exclusive=payload.is_exclusive,
            has_active_exclusive=conflict is not None,
        )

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


async def list_franchises(session: AsyncSession) -> list[FranchiseDetailOut]:
    """List franchises with linked agreements and territory mappings (HR-FSD-035)."""
    franchises = (await session.execute(select(HrFranchises))).scalars().all()
    agreements = (await session.execute(select(FranchiseAgreements))).scalars().all()
    territories = (await session.execute(select(FranchiseTerritories))).scalars().all()

    ag_by_franchise: dict[UUID, list[FranchiseAgreements]] = {}
    ag_ids_by_franchise: dict[UUID, set[UUID]] = {}
    for ag in agreements:
        ag_by_franchise.setdefault(ag.franchise_id, []).append(ag)
        ag_ids_by_franchise.setdefault(ag.franchise_id, set()).add(ag.franchise_agreement_id)

    items: list[FranchiseDetailOut] = []
    for fr in franchises:
        ag_ids = ag_ids_by_franchise.get(fr.franchise_id, set())
        fr_territories = [t for t in territories if t.franchise_agreement_id in ag_ids]
        items.append(
            FranchiseDetailOut(
                franchise_id=fr.franchise_id,
                organisation_id=fr.organisation_id,
                franchise_name=fr.franchise_name,
                status=fr.status,
                agreements=[FranchiseAgreementOut.model_validate(a) for a in ag_by_franchise.get(fr.franchise_id, [])],
                territories=[FranchiseTerritoryOut.model_validate(t) for t in fr_territories],
            )
        )
    return items


async def update_franchise_status(
    session: AsyncSession, franchise_id: UUID, status: str
) -> HrFranchises:
    """Update franchise lifecycle status and emit FranchiseChanged (Flow #21)."""
    franchise = (
        await session.execute(
            select(HrFranchises).where(HrFranchises.franchise_id == franchise_id)
        )
    ).scalar_one_or_none()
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
) -> FranchiseAgreements:
    """Activate a DRAFT franchise agreement after verifying signed document XREF."""
    agreement = (
        await session.execute(
            select(FranchiseAgreements).where(
                FranchiseAgreements.franchise_agreement_id == agreement_id
            )
        )
    ).scalar_one_or_none()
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
    session: AsyncSession, agreement_id: UUID
) -> FranchiseAgreements:
    """End a franchise agreement, freeing exclusive territories and notifying FMS."""
    agreement = (
        await session.execute(
            select(FranchiseAgreements).where(
                FranchiseAgreements.franchise_agreement_id == agreement_id
            )
        )
    ).scalar_one_or_none()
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


async def list_franchise_staff(
    session: AsyncSession, franchise_id: UUID
) -> list[CrmsFieldOfficerOut]:
    """List active FRANCHISE_STAFF workers mapped to a franchise's territory districts."""
    franchise = (
        await session.execute(
            select(HrFranchises.franchise_id).where(HrFranchises.franchise_id == franchise_id)
        )
    ).scalar_one_or_none()
    if franchise is None:
        raise NotFoundError("Franchise")

    rows = (
        await session.execute(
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
            .join(
                FranchiseTerritories,
                FranchiseTerritories.district_code == HrBranchDistricts.district_code,
            )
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
        )
    ).all()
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


async def list_personas(session: AsyncSession) -> list[HrPersonaCatalogue]:
    return list((await session.execute(select(HrPersonaCatalogue))).scalars().all())


async def grant_crms_persona(
    session: AsyncSession, caller: CallerIdentity, payload: PersonaGrantCreate
) -> AccessGrantOut:
    persona = (
        await session.execute(
            select(HrPersonaCatalogue).where(HrPersonaCatalogue.persona_id == payload.persona_id)
        )
    ).scalar_one_or_none()
    if persona is None:
        raise NotFoundError("CRMS Persona")

    assert_persona_grant_authorized(
        caller,
        grantable_by=persona.grantable_by,
        scope_type=persona.scope_type,
        scope_office_id=payload.scope_office_id,
        caller_department_code=payload.caller_department_code,
    )

    now = datetime.now(timezone.utc)
    if payload.board_member_id is not None and payload.employee_id is None:
        # HR-FR-062 [To confirm]: non-employee Board directors link via hr_board_members without employee payroll row.
        bm = (
            await session.execute(
                select(HrBoardMembers).where(HrBoardMembers.board_member_id == payload.board_member_id)
            )
        ).scalar_one_or_none()
        if bm is None:
            raise NotFoundError("Board member")
        grant_id = uuid4()
        enqueue_outbox_event(
            session,
            aggregate_type="CRMS_ACCESS_GRANT",
            aggregate_id=grant_id,
            event_type="RoleGranted",
            payload={
                "grant_id": grant_id,
                "board_member_id": bm.board_member_id,
                "user_id": bm.user_id,
                "persona_code": persona.persona_code,
                "role_ids": [str(r) for r in persona.role_ids],
                "scope_type": persona.scope_type,
            },
        )
        await session.commit()
        return AccessGrantOut(
            grant_id=grant_id,
            employee_id=None,
            board_member_id=bm.board_member_id,
            persona_id=persona.persona_id,
            scope_office_id=payload.scope_office_id,
            granted_by_user_id=caller.user_id,
            reason=payload.reason,
            valid_from=now,
            revoked_at=None,
        )

    assert payload.employee_id is not None
    grant = HrAccessGrants(
        employee_id=payload.employee_id,
        persona_id=persona.persona_id,
        scope_office_id=payload.scope_office_id,
        granted_by_user_id=caller.user_id,
        reason=payload.reason,
        valid_from=now,
        created_by_user_id=caller.user_id,
    )
    session.add(grant)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="CRMS_ACCESS_GRANT",
        aggregate_id=grant.grant_id,
        event_type="RoleGranted",
        payload={
            "grant_id": grant.grant_id,
            "employee_id": grant.employee_id,
            "persona_code": persona.persona_code,
            "role_ids": [str(r) for r in persona.role_ids],
            "scope_office_id": grant.scope_office_id,
        },
    )
    await session.commit()
    await session.refresh(grant)
    return AccessGrantOut(
        grant_id=grant.grant_id,
        employee_id=grant.employee_id,
        persona_id=grant.persona_id,
        scope_office_id=grant.scope_office_id,
        granted_by_user_id=grant.granted_by_user_id,
        reason=grant.reason,
        valid_from=grant.valid_from,
        revoked_at=grant.revoked_at,
    )


async def revoke_crms_persona(
    session: AsyncSession, caller: CallerIdentity, grant_id: UUID, reason: str
) -> AccessGrantOut:
    grant = (
        await session.execute(select(HrAccessGrants).where(HrAccessGrants.grant_id == grant_id))
    ).scalar_one_or_none()
    if grant is None:
        raise NotFoundError("CRMS access grant")
    if grant.revoked_at is not None:
        raise ConflictError("Access grant is already revoked.")

    now = datetime.now(timezone.utc)
    grant.revoked_at = now
    enqueue_outbox_event(
        session,
        aggregate_type="CRMS_ACCESS_GRANT",
        aggregate_id=grant.grant_id,
        event_type="RoleRevoked",
        payload={
            "grant_id": grant.grant_id,
            "employee_id": grant.employee_id,
            "persona_id": grant.persona_id,
            "revoked_by_user_id": caller.user_id,
            "reason": reason,
        },
    )
    await session.commit()
    await session.refresh(grant)
    return AccessGrantOut(
        grant_id=grant.grant_id,
        employee_id=grant.employee_id,
        persona_id=grant.persona_id,
        scope_office_id=grant.scope_office_id,
        granted_by_user_id=grant.granted_by_user_id,
        reason=grant.reason,
        valid_from=grant.valid_from,
        revoked_at=grant.revoked_at,
    )
