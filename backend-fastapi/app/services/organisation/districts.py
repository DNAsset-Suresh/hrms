"""Submodule B3.4a — District office mappings, manager assignment & field officers (Module H12)."""

from __future__ import annotations

from datetime import date
from uuid import UUID, uuid4

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import ConnectorBundle
from app.connectors.registry import get_connectors
from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, NotFoundError
from app.core.logging import get_correlation_id, get_logger
from app.db.spatial import is_postgis_installed
from app.models.h1_org import HrBranches, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h6_leave import HrLeaveRequests
from app.models.h12_district import HrBranchDistricts, HrWorkerLocations
from app.pdp.dependencies import assert_any_role_permission, has_any_role_permission
from app.pdp.rls import apply_caller_rls_context
from app.schemas.districts import (
    BranchDistrictCreate,
    CrmsDistrictOfficeOut,
    CrmsFieldOfficerOut,
    WorkerLocationUpsert,
)
from app.services.employee.directory import (
    enforce_employee_access,
    load_employee_and_primary_assignment,
)
from app.services.organisation.seat_hiring import assert_manager_seat
from app.services.organisation.shared_offices import load_branch_in_company
from app.services.outbox import enqueue_outbox_event

logger = get_logger(__name__)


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

    await assert_manager_seat(session, branch, position_id)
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


async def _upsert_worker_location_pg(
    session: AsyncSession,
    *,
    employee_id: UUID,
    caller_user_id: UUID,
    latitude: float,
    longitude: float,
) -> HrWorkerLocations:
    postgis = await is_postgis_installed(session)
    point_expr = "ST_GeogFromText(:point_val)" if postgis else "point(:lng, :lat)"
    sql = text(
        f"INSERT INTO hr_worker_locations "
        f"(worker_location_id, employee_id, base_location, updated_by_user_id, created_by_user_id) "
        f"VALUES (:loc_id, :emp_id, {point_expr}, :uid, :uid) "
        f"ON CONFLICT (employee_id) DO UPDATE SET "
        f"base_location = EXCLUDED.base_location, "
        f"updated_by_user_id = EXCLUDED.updated_by_user_id, "
        f"updated_at = now() "
        f"RETURNING worker_location_id, employee_id, updated_by_user_id"
    )
    row = (
        await session.execute(
            sql,
            {
                "loc_id": uuid4(),
                "emp_id": employee_id,
                "uid": caller_user_id,
                "point_val": f"SRID=4326;POINT({longitude} {latitude})",
                "lng": longitude,
                "lat": latitude,
            },
        )
    ).one()
    return HrWorkerLocations(
        worker_location_id=row.worker_location_id,
        employee_id=row.employee_id,
        base_location=f"SRID=4326;POINT({longitude} {latitude})",
        updated_by_user_id=row.updated_by_user_id,
        created_by_user_id=caller_user_id,
    )


async def _upsert_worker_location_orm(
    session: AsyncSession,
    *,
    employee_id: UUID,
    caller_user_id: UUID,
    latitude: float,
    longitude: float,
) -> HrWorkerLocations:
    existing = (
        await session.execute(
            select(HrWorkerLocations)
            .where(HrWorkerLocations.employee_id == employee_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    wkt_point = f"SRID=4326;POINT({longitude} {latitude})"
    if existing is not None:
        existing.base_location = wkt_point
        existing.updated_by_user_id = caller_user_id
        return existing
    loc = HrWorkerLocations(
        employee_id=employee_id,
        base_location=wkt_point,
        updated_by_user_id=caller_user_id,
        created_by_user_id=caller_user_id,
    )
    session.add(loc)
    return loc


async def _dispatch_location_connectors(
    session: AsyncSession,
    *,
    connectors: ConnectorBundle | None,
    actor_user_id: UUID,
    employee_id: UUID,
) -> None:
    conn = connectors or get_connectors()
    corr_id = get_correlation_id()
    district_codes: tuple[str, ...] = ()
    if isinstance(session, AsyncSession):
        rows = (
            await session.execute(
                select(HrBranchDistricts.district_code)
                .join(HrEmployeeAssignments, HrEmployeeAssignments.branch_id == HrBranchDistricts.branch_id)
                .where(
                    HrEmployeeAssignments.employee_id == employee_id,
                    HrEmployeeAssignments.is_primary.is_(True),
                    HrEmployeeAssignments.valid_until.is_(None),
                    HrBranchDistricts.is_active.is_(True),
                )
            )
        ).scalars().all()
        district_codes = tuple(sorted({str(code) for code in rows}))
    try:
        await conn.crms.notify_officer_availability(
            employee_id=employee_id,
            availability_status="BASE_LOCATION_UPDATED",
            district_codes=district_codes,
            correlation_id=corr_id,
        )
        await conn.shared_core.write_audit_event(
            actor_user_id=actor_user_id,
            action="EMPLOYEE_BASE_LOCATION_UPSERT",
            resource_type="WORKER_LOCATION",
            resource_id=str(employee_id),
            correlation_id=corr_id,
        )
    except Exception:
        logger.warning(
            "Connector dispatch failed after commit for base location (%s); outbox remains queued.",
            employee_id,
            exc_info=True,
        )


async def _authorize_worker_location_write(
    session: AsyncSession, caller: CallerIdentity, employee_id: UUID
) -> None:
    assert_any_role_permission(
        caller,
        ("employee.lifecycle.manage", "employee.view"),
        message="Caller lacks permission to update field officer base location.",
    )
    await apply_caller_rls_context(session, caller)
    emp, assignment = await load_employee_and_primary_assignment(
        session, employee_id, company_id=caller.company_id
    )
    action = (
        "employee.lifecycle.manage"
        if has_any_role_permission(caller, ("employee.lifecycle.manage",))
        else "employee.view"
    )
    await enforce_employee_access(
        session,
        caller=caller,
        emp=emp,
        assignment=assignment,
        action=action,
        sensitivity_class="CONFIDENTIAL",
        resource_type="WORKER_LOCATION",
    )


async def upsert_worker_base_location(
    session: AsyncSession,
    caller: CallerIdentity,
    employee_id: UUID,
    payload: WorkerLocationUpsert,
    *,
    connectors: ConnectorBundle | None = None,
) -> HrWorkerLocations:
    """Upsert SRID 4326 POINT base location enforcing branch ABAC for field officers."""
    await _authorize_worker_location_write(session, caller, employee_id)

    handler = _upsert_worker_location_pg if isinstance(session, AsyncSession) else _upsert_worker_location_orm
    loc = await handler(
        session,
        employee_id=employee_id,
        caller_user_id=caller.user_id,
        latitude=payload.latitude,
        longitude=payload.longitude,
    )
    enqueue_outbox_event(
        session,
        aggregate_type="EMPLOYEE",
        aggregate_id=employee_id,
        event_type="EmployeeAssignmentChanged",
        payload={"employee_id": employee_id, "location_updated": True},
    )
    await session.commit()
    await _dispatch_location_connectors(
        session, connectors=connectors, actor_user_id=caller.user_id, employee_id=employee_id
    )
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
