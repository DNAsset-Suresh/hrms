"""Submodule B3.1 — Companies, branches, departments, and teams (Module H1)."""

from __future__ import annotations

from datetime import date
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, NotFoundError, ValidationAppError
from app.models.h1_org import HrBranches, HrCompanies, HrDepartments, HrTeams
from app.models.h2_employees import HrEmployeeAssignments
from app.schemas.org import BranchCreate, CompanyCreate, DepartmentCreate, TeamCreate
from app.services.outbox import enqueue_outbox_event

MAX_DEPARTMENT_DEPTH = 6


def validate_department_tree_link(
    parent_map: dict[UUID, UUID | None],
    *,
    branch_map: dict[UUID, UUID],
    branch_id: UUID,
    parent_department_id: UUID | None,
    self_department_id: UUID | None = None,
) -> int:
    """Validate parent branch consistency, cycle freedom, and depth <= 6 (HR-FR-002)."""
    if parent_department_id is None:
        return 1
    if parent_department_id not in branch_map:
        raise NotFoundError("Parent department")
    if branch_map[parent_department_id] != branch_id:
        raise ValidationAppError("Parent department must belong to the same branch.")

    depth = 1
    visited: set[UUID] = {self_department_id} if self_department_id is not None else set()
    cursor: UUID | None = parent_department_id
    while cursor is not None:
        if cursor in visited:
            raise ValidationAppError("Department hierarchy cannot contain cycles.")
        visited.add(cursor)
        depth += 1
        if depth > MAX_DEPARTMENT_DEPTH:
            raise ValidationAppError(f"Department tree depth cannot exceed {MAX_DEPARTMENT_DEPTH}.")
        cursor = parent_map.get(cursor)
    return depth


async def load_branch_in_company(
    session: AsyncSession,
    branch_id: UUID,
    company_id: UUID,
    *,
    for_update: bool = False,
) -> HrBranches:
    """Fetch a branch verifying company tenant ownership, optionally locking the row."""
    stmt = select(HrBranches).where(
        HrBranches.branch_id == branch_id,
        HrBranches.company_id == company_id,
    )
    if for_update:
        stmt = stmt.with_for_update()
    branch = (await session.execute(stmt)).scalar_one_or_none()
    if branch is None:
        raise NotFoundError("Branch")
    return branch


async def create_company(
    session: AsyncSession, caller: CallerIdentity, payload: CompanyCreate
) -> HrCompanies:
    """Create a legal company mapped to a shared platform organisation ID."""
    code = payload.company_code.upper()
    existing = (
        await session.execute(
            select(HrCompanies).where(
                (HrCompanies.company_code == code)
                | (HrCompanies.organisation_id == payload.organisation_id)
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise ConflictError("Company code or shared organisation_id already exists.")

    company = HrCompanies(
        organisation_id=payload.organisation_id,
        company_code=code,
        legal_name=payload.legal_name,
        payroll_currency=payload.payroll_currency.upper(),
        company_status="ACTIVE",
        created_by_user_id=caller.user_id,
    )
    session.add(company)
    await session.commit()
    await session.refresh(company)
    return company


async def list_companies(
    session: AsyncSession, *, limit: int = 100, offset: int = 0
) -> list[HrCompanies]:
    """List legal companies with deterministic ordering and pagination bounds."""
    stmt = (
        select(HrCompanies)
        .order_by(HrCompanies.company_code.asc())
        .limit(limit)
        .offset(offset)
    )
    return list((await session.execute(stmt)).scalars().all())


async def _assert_branch_uniqueness(session: AsyncSession, payload: BranchCreate) -> None:
    if payload.is_head_office:
        existing_ho = (
            await session.execute(
                select(HrBranches.branch_id).where(
                    HrBranches.company_id == payload.company_id,
                    HrBranches.is_head_office.is_(True),
                )
            )
        ).scalar_one_or_none()
        if existing_ho is not None:
            raise ConflictError("Company already has a Head Office branch.")

    duplicate = (
        await session.execute(
            select(HrBranches.branch_id).where(
                (HrBranches.office_id == payload.office_id)
                | (HrBranches.branch_code == payload.branch_code.upper())
            )
        )
    ).scalar_one_or_none()
    if duplicate is not None:
        raise ConflictError("Branch code or shared office_id is already mapped.")


async def create_branch(
    session: AsyncSession, caller: CallerIdentity, payload: BranchCreate
) -> HrBranches:
    """Create a branch mapped to shared office_id and enqueue BranchCreated outbox event."""
    await _assert_branch_uniqueness(session, payload)
    branch = HrBranches(
        company_id=payload.company_id,
        office_id=payload.office_id,
        branch_code=payload.branch_code.upper(),
        branch_name=payload.branch_name,
        is_head_office=payload.is_head_office,
        reporting_pattern=payload.reporting_pattern,
        opened_on=payload.opened_on,
        branch_status="ACTIVE",
        created_by_user_id=caller.user_id,
    )
    session.add(branch)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="BRANCH",
        aggregate_id=branch.branch_id,
        event_type="BranchCreated",
        payload={
            "branch_id": branch.branch_id,
            "company_id": branch.company_id,
            "office_id": branch.office_id,
            "branch_code": branch.branch_code,
            "branch_status": branch.branch_status,
        },
    )
    await session.commit()
    await session.refresh(branch)
    return branch


async def close_branch(
    session: AsyncSession, caller: CallerIdentity, branch_id: UUID, closed_on: date
) -> HrBranches:
    """Close a branch in the caller's company after verifying no active employees remain."""
    branch = await load_branch_in_company(session, branch_id, caller.company_id, for_update=True)
    active_assignment = (
        await session.execute(
            select(HrEmployeeAssignments.assignment_id)
            .where(
                HrEmployeeAssignments.branch_id == branch_id,
                HrEmployeeAssignments.valid_until.is_(None),
            )
            .limit(1)
        )
    ).scalar_one_or_none()
    if active_assignment is not None:
        raise ConflictError("Cannot close a branch that still has active assigned employees.")

    branch.branch_status = "CLOSED"
    branch.closed_on = closed_on
    enqueue_outbox_event(
        session,
        aggregate_type="BRANCH",
        aggregate_id=branch.branch_id,
        event_type="BranchChanged",
        payload={
            "branch_id": branch.branch_id,
            "company_id": branch.company_id,
            "branch_status": branch.branch_status,
            "closed_on": closed_on.isoformat(),
        },
    )
    await session.commit()
    await session.refresh(branch)
    return branch


async def list_branches(
    session: AsyncSession, company_id: UUID, *, limit: int = 100, offset: int = 0
) -> list[HrBranches]:
    """List company branches with deterministic ordering and pagination bounds."""
    stmt = (
        select(HrBranches)
        .where(HrBranches.company_id == company_id)
        .order_by(HrBranches.branch_code.asc())
        .limit(limit)
        .offset(offset)
    )
    return list((await session.execute(stmt)).scalars().all())


async def create_department(
    session: AsyncSession, caller: CallerIdentity, payload: DepartmentCreate
) -> HrDepartments:
    """Create a branch department enforcing parent tree depth <= 6 and cycle freedom."""
    await load_branch_in_company(session, payload.branch_id, payload.company_id)
    branch_depts = (
        await session.execute(
            select(HrDepartments).where(HrDepartments.company_id == payload.company_id)
        )
    ).scalars().all()
    validate_department_tree_link(
        {d.department_id: d.parent_department_id for d in branch_depts},
        branch_map={d.department_id: d.branch_id for d in branch_depts},
        branch_id=payload.branch_id,
        parent_department_id=payload.parent_department_id,
    )
    code = payload.department_code.upper()
    if any(d.branch_id == payload.branch_id and d.department_code == code for d in branch_depts):
        raise ConflictError("Department code already exists in this branch.")

    dept = HrDepartments(
        company_id=payload.company_id,
        branch_id=payload.branch_id,
        parent_department_id=payload.parent_department_id,
        department_code=code,
        department_name=payload.department_name,
        valid_from=payload.valid_from,
        created_by_user_id=caller.user_id,
    )
    session.add(dept)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="DEPARTMENT",
        aggregate_id=dept.department_id,
        event_type="DepartmentChanged",
        payload={"department_id": dept.department_id, "branch_id": dept.branch_id},
    )
    await session.commit()
    await session.refresh(dept)
    return dept


async def list_departments(
    session: AsyncSession,
    branch_id: UUID | None = None,
    *,
    company_id: UUID | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrDepartments]:
    """List departments scoped by company/branch with deterministic pagination."""
    stmt = select(HrDepartments).order_by(HrDepartments.department_code.asc())
    if company_id is not None:
        stmt = stmt.where(HrDepartments.company_id == company_id)
    if branch_id is not None:
        stmt = stmt.where(HrDepartments.branch_id == branch_id)
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def create_team(session: AsyncSession, caller: CallerIdentity, payload: TeamCreate) -> HrTeams:
    """Create a team under a department owned by the caller's company."""
    dept = (
        await session.execute(
            select(HrDepartments.department_id).where(
                HrDepartments.department_id == payload.department_id,
                HrDepartments.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if dept is None:
        raise NotFoundError("Department")

    team = HrTeams(
        department_id=payload.department_id,
        team_name=payload.team_name,
        lead_position_id=payload.lead_position_id,
        is_active=True,
        created_by_user_id=caller.user_id,
    )
    session.add(team)
    await session.commit()
    await session.refresh(team)
    return team


async def list_teams(
    session: AsyncSession,
    *,
    company_id: UUID,
    department_id: UUID | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrTeams]:
    """List teams scoped to caller company with optional department filter."""
    stmt = (
        select(HrTeams)
        .join(HrDepartments, HrDepartments.department_id == HrTeams.department_id)
        .where(HrDepartments.company_id == company_id)
        .order_by(HrTeams.team_name.asc())
    )
    if department_id is not None:
        stmt = stmt.where(HrTeams.department_id == department_id)
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())
