"""Submodule B3.4a — District office mappings, manager assignment & field officers (Module H12)."""

from __future__ import annotations

from datetime import date
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, NotFoundError
from app.models.h1_org import HrBranches, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h6_leave import HrLeaveRequests
from app.models.h12_district import HrBranchDistricts, HrWorkerLocations
from app.schemas.districts import (
    BranchDistrictCreate,
    CrmsDistrictOfficeOut,
    CrmsFieldOfficerOut,
    WorkerLocationUpsert,
)
from app.services.organisation.entities import load_branch_in_company
from app.services.outbox import enqueue_outbox_event


async def map_branch_district(
    session: AsyncSession, caller: CallerIdentity, payload: BranchDistrictCreate
) -> HrBranchDistricts:
    """Map an administrative district code to a company branch and emit BranchChanged."""
    await load_branch_in_company(session, payload.branch_id, caller.company_id)
    code = payload.district_code.strip().upper()
    if payload.is_active:
        existing_active = (
            await session.execute(
                select(HrBranchDistricts.branch_district_id)
                .where(
                    HrBranchDistricts.district_code == code,
                    HrBranchDistricts.is_active.is_(True),
                )
                .with_for_update()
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
    session: AsyncSession,
    branch_id: UUID,
    position_id: UUID,
    *,
    company_id: UUID | None = None,
) -> HrBranches:
    """Assign district manager position to a branch with row locking and optional tenant check."""
    stmt = select(HrBranches).where(HrBranches.branch_id == branch_id).with_for_update()
    if company_id is not None:
        stmt = stmt.where(HrBranches.company_id == company_id)
    branch = (await session.execute(stmt)).scalar_one_or_none()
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
    """Upsert SRID 4326 POINT base location for a field officer in caller's company."""
    emp = (
        await session.execute(
            select(HrEmployees.employee_id).where(
                HrEmployees.employee_id == employee_id,
                HrEmployees.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if emp is None:
        raise NotFoundError("Employee")

    existing = (
        await session.execute(
            select(HrWorkerLocations)
            .where(HrWorkerLocations.employee_id == employee_id)
            .with_for_update()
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


async def list_crms_district_offices(
    session: AsyncSession,
    *,
    company_id: UUID | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[CrmsDistrictOfficeOut]:
    """List active district-to-branch office mappings with deterministic pagination."""
    stmt = (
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
        .order_by(HrBranchDistricts.district_code.asc())
    )
    if company_id is not None:
        stmt = stmt.where(HrBranches.company_id == company_id)
    rows = (await session.execute(stmt.limit(limit).offset(offset))).all()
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


async def _on_leave_employee_ids(session: AsyncSession, ref: date) -> set[UUID]:
    return set(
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


async def list_available_field_officers(
    session: AsyncSession,
    *,
    company_id: UUID | None = None,
    today: date | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[CrmsFieldOfficerOut]:
    """Return active Field Officers not on approved leave today (HR-FR-057)."""
    on_leave_ids = await _on_leave_employee_ids(session, today or date.today())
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
        .join(HrDesignations, HrDesignations.designation_id == HrEmployeeAssignments.designation_id)
        .where(
            HrEmployees.employee_status == "ACTIVE",
            HrDesignations.designation_code.in_(["FIELD_OFFICER", "SITE_INSPECTION_OFFICER"]),
        )
        .order_by(HrEmployees.employee_number.asc())
    )
    if company_id is not None:
        stmt = stmt.where(HrEmployees.company_id == company_id)
    if on_leave_ids:
        stmt = stmt.where(HrEmployees.employee_id.not_in(on_leave_ids))
    rows = (await session.execute(stmt.limit(limit).offset(offset))).all()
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
