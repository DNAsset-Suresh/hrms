"""Department tree and teams under a Head Office or branch (HR-FR-002 / HR-FSD-002, ADR-0026).

Every change locks the owning branch row first, so a close or two opposite moves cannot
pass each other. Assigning a person or position takes the same lock in shared mode.
"""

from __future__ import annotations

from datetime import date
from uuid import UUID

from sqlalchemy import ColumnElement, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, NotFoundError, ValidationAppError
from app.db.session import apply_rls_context
from app.models.h1_org import HrBranches, HrDepartments, HrPositions, HrTeams
from app.models.h2_employees import HrEmployeeAssignments
from app.schemas.org import DepartmentCreate, DepartmentUpdate, TeamCreate, TeamUpdate
from app.services.organisation.setup_scope import can_set_up_any_company, resolve_setup_company
from app.services.organisation.shared_offices import load_branch_in_company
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
            raise ValidationAppError(
                "Department hierarchy cannot contain cycles.", code="DEPARTMENT_CYCLE"
            )
        visited.add(cursor)
        depth += 1
        if depth > MAX_DEPARTMENT_DEPTH:
            raise _too_deep()
        cursor = parent_map.get(cursor)
    return depth


def _too_deep() -> ValidationAppError:
    return ValidationAppError(
        f"Department tree depth cannot exceed {MAX_DEPARTMENT_DEPTH}.", code="DEPARTMENT_DEPTH_EXCEEDED"
    )


def _closed(kind: str) -> ConflictError:
    return ConflictError(f"{kind.title()} is closed.", code=f"{kind.upper()}_CLOSED")


def _invalid_unit(message: str) -> ValidationAppError:
    return ValidationAppError(message, code="INVALID_DEPARTMENT")


async def assert_unit_accepts_people(
    session: AsyncSession, *, branch_id: UUID, department_id: UUID | None, team_id: UUID | None
) -> None:
    """Allow only an open department of this branch, and an active team of that department."""
    if department_id is None and team_id is None:
        return
    if department_id is None:
        raise _invalid_unit("Choose the department that the team belongs to.")
    await session.execute(
        select(HrBranches.branch_id).where(HrBranches.branch_id == branch_id).with_for_update(read=True)
    )
    department = (
        await session.execute(
            select(HrDepartments.branch_id, HrDepartments.valid_until).where(
                HrDepartments.department_id == department_id
            )
        )
    ).one_or_none()
    if department is None or department.branch_id != branch_id:
        raise _invalid_unit("Department does not belong to this branch.")
    if department.valid_until is not None:
        raise _closed("department")
    if team_id is None:
        return
    team = (
        await session.execute(
            select(HrTeams.department_id, HrTeams.is_active).where(HrTeams.team_id == team_id)
        )
    ).one_or_none()
    if team is None or team.department_id != department_id:
        raise _invalid_unit("Team does not belong to this department.")
    if not team.is_active:
        raise _closed("team")


async def _lock_branch(session: AsyncSession, branch_id: UUID) -> None:
    await session.execute(
        select(HrBranches.branch_id).where(HrBranches.branch_id == branch_id).with_for_update()
    )


async def _load_department(
    session: AsyncSession, caller: CallerIdentity, department_id: UUID
) -> HrDepartments:
    """Fetch an open department the caller may manage, holding its branch lock."""
    stmt = select(HrDepartments).where(HrDepartments.department_id == department_id)
    if not can_set_up_any_company(caller):
        stmt = stmt.where(HrDepartments.company_id == caller.company_id)
    found = (await session.execute(stmt)).scalar_one_or_none()
    if found is None:
        raise NotFoundError("Department")
    await _lock_branch(session, found.branch_id)
    department = (await session.execute(stmt.execution_options(populate_existing=True))).scalar_one()
    if department.valid_until is not None:
        raise _closed("department")
    return department


async def _assert_branch_not_closed(session: AsyncSession, branch_id: UUID) -> None:
    status = await session.scalar(select(HrBranches.branch_status).where(HrBranches.branch_id == branch_id))
    if status == "CLOSED":
        raise ConflictError("Branch is closed.", code="BRANCH_CLOSED")


async def _company_tree(session: AsyncSession, company_id: UUID) -> list[HrDepartments]:
    stmt = select(HrDepartments).where(HrDepartments.company_id == company_id)
    return list((await session.execute(stmt.execution_options(populate_existing=True))).scalars())


def _subtree_height(departments: list[HrDepartments], root_id: UUID) -> int:
    children: dict[UUID, list[UUID]] = {}
    for d in departments:
        if d.parent_department_id is not None and d.valid_until is None:
            children.setdefault(d.parent_department_id, []).append(d.department_id)
    height, level, seen = 0, [root_id], set[UUID]()
    while level:
        height += 1
        seen.update(level)
        level = [c for parent in level for c in children.get(parent, []) if c not in seen]
    return height


def _check_parent(
    departments: list[HrDepartments], branch_id: UUID, parent_id: UUID | None, self_id: UUID | None = None
) -> None:
    depth = validate_department_tree_link(
        {d.department_id: d.parent_department_id for d in departments},
        branch_map={d.department_id: d.branch_id for d in departments},
        branch_id=branch_id,
        parent_department_id=parent_id,
        self_department_id=self_id,
    )
    if any(d.department_id == parent_id and d.valid_until is not None for d in departments):
        raise _closed("department")
    if self_id is not None and depth + _subtree_height(departments, self_id) - 1 > MAX_DEPARTMENT_DEPTH:
        raise _too_deep()


def _enqueue_department_event(session: AsyncSession, department: HrDepartments) -> None:
    """DepartmentChanged carries IDs and status only (HR-FSD-002)."""
    enqueue_outbox_event(
        session,
        aggregate_type="DEPARTMENT",
        aggregate_id=department.department_id,
        event_type="DepartmentChanged",
        payload={
            "department_id": department.department_id,
            "branch_id": department.branch_id,
            "parent_department_id": department.parent_department_id,
            "status": "OPEN" if department.valid_until is None else "CLOSED",
        },
    )


async def create_department(
    session: AsyncSession, caller: CallerIdentity, payload: DepartmentCreate
) -> HrDepartments:
    """Create a department or sub-department under a Head Office or branch."""
    company_id = resolve_setup_company(caller, payload.company_id)
    await load_branch_in_company(session, payload.branch_id, company_id)
    await _lock_branch(session, payload.branch_id)
    await _assert_branch_not_closed(session, payload.branch_id)
    departments = await _company_tree(session, company_id)
    _check_parent(departments, payload.branch_id, payload.parent_department_id)
    code = payload.department_code.upper()
    if any(d.branch_id == payload.branch_id and d.department_code == code for d in departments):
        raise ConflictError("Department code already exists in this branch.")
    department = HrDepartments(
        company_id=company_id,
        branch_id=payload.branch_id,
        parent_department_id=payload.parent_department_id,
        department_code=code,
        department_name=payload.department_name,
        valid_from=payload.valid_from,
        created_by_user_id=caller.user_id,
    )
    session.add(department)
    await session.flush()
    _enqueue_department_event(session, department)
    await session.commit()
    await session.refresh(department)
    return department


async def update_department(
    session: AsyncSession, caller: CallerIdentity, department_id: UUID, payload: DepartmentUpdate
) -> HrDepartments:
    """Rename a department or move it within its branch, effective today."""
    department = await _load_department(session, caller, department_id)
    if "parent_department_id" in payload.model_fields_set:
        departments = await _company_tree(session, department.company_id)
        _check_parent(departments, department.branch_id, payload.parent_department_id, department_id)
        department.parent_department_id = payload.parent_department_id
    if payload.department_name is not None:
        department.department_name = payload.department_name
    _enqueue_department_event(session, department)
    await session.commit()
    await session.refresh(department)
    return department


async def _assert_nobody_left(
    session: AsyncSession,
    company_id: UUID,
    *,
    kind: str,
    assigned: ColumnElement[bool],
    positioned: ColumnElement[bool],
) -> None:
    """Refuse closing while current or future assignments, or unclosed positions, remain."""
    # Assignments are row-secured by company, so look them up as the record's company.
    await apply_rls_context(session, company_id=company_id, branch_ids=["*"])
    still_assigned = await session.scalar(
        select(HrEmployeeAssignments.assignment_id)
        .where(
            assigned,
            or_(
                HrEmployeeAssignments.valid_until.is_(None),
                HrEmployeeAssignments.valid_until >= date.today(),
            ),
        )
        .limit(1)
    )
    if still_assigned is not None:
        raise ConflictError(
            f"Move the employees out of this {kind} before closing it.",
            code=f"{kind.upper()}_HAS_ACTIVE_EMPLOYEES",
        )
    open_position = await session.scalar(
        select(HrPositions.position_id).where(positioned, HrPositions.position_status != "CLOSED").limit(1)
    )
    if open_position is not None:
        raise ConflictError(
            f"Close or move the positions in this {kind} before closing it.",
            code=f"{kind.upper()}_HAS_OPEN_POSITIONS",
        )


async def close_department(
    session: AsyncSession, caller: CallerIdentity, department_id: UUID
) -> HrDepartments:
    """End-date an empty department and deactivate its teams. Nothing is deleted."""
    department = await _load_department(session, caller, department_id)
    open_child = await session.scalar(
        select(HrDepartments.department_id)
        .where(HrDepartments.parent_department_id == department_id, HrDepartments.valid_until.is_(None))
        .limit(1)
    )
    if open_child is not None:
        raise ConflictError(
            "Close or move the sub-departments first.", code="DEPARTMENT_HAS_SUB_DEPARTMENTS"
        )
    teams = list(
        (await session.execute(select(HrTeams).where(HrTeams.department_id == department_id))).scalars()
    )
    team_ids = [t.team_id for t in teams]
    await _assert_nobody_left(
        session,
        department.company_id,
        kind="department",
        assigned=or_(
            HrEmployeeAssignments.department_id == department_id,
            HrEmployeeAssignments.team_id.in_(team_ids),
        ),
        positioned=or_(HrPositions.department_id == department_id, HrPositions.team_id.in_(team_ids)),
    )
    # A department that has not started yet must not end before it starts.
    department.valid_until = max(date.today(), department.valid_from)
    for team in teams:
        team.is_active = False
    _enqueue_department_event(session, department)
    await session.commit()
    await session.refresh(department)
    return department


async def list_departments(
    session: AsyncSession,
    caller: CallerIdentity,
    branch_id: UUID | None = None,
    *,
    company_id: UUID | None = None,
    include_closed: bool = False,
    limit: int = 100,
    offset: int = 0,
) -> list[HrDepartments]:
    """List departments of a company the caller may read, open ones by default."""
    scoped = resolve_setup_company(caller, company_id)
    stmt = (
        select(HrDepartments)
        .where(HrDepartments.company_id == scoped)
        .order_by(HrDepartments.department_code.asc(), HrDepartments.department_id.asc())
    )
    if branch_id is not None:
        stmt = stmt.where(HrDepartments.branch_id == branch_id)
    if not include_closed:
        stmt = stmt.where(HrDepartments.valid_until.is_(None))
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def create_team(session: AsyncSession, caller: CallerIdentity, payload: TeamCreate) -> HrTeams:
    """Create a team under an open department."""
    department = await _load_department(session, caller, payload.department_id)
    await _assert_branch_not_closed(session, department.branch_id)
    if payload.lead_position_id is not None:
        lead_branch = await session.scalar(
            select(HrPositions.branch_id).where(HrPositions.position_id == payload.lead_position_id)
        )
        if lead_branch != department.branch_id:
            raise ValidationAppError("Team lead position must belong to the same branch.")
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


async def _load_team(
    session: AsyncSession, caller: CallerIdentity, team_id: UUID
) -> tuple[HrTeams, HrDepartments]:
    department_id = await session.scalar(select(HrTeams.department_id).where(HrTeams.team_id == team_id))
    if department_id is None:
        raise NotFoundError("Team")
    department = await _load_department(session, caller, department_id)
    team = (
        await session.execute(
            select(HrTeams).where(HrTeams.team_id == team_id).execution_options(populate_existing=True)
        )
    ).scalar_one()
    if not team.is_active:
        raise _closed("team")
    return team, department


async def update_team(
    session: AsyncSession, caller: CallerIdentity, team_id: UUID, payload: TeamUpdate
) -> HrTeams:
    """Rename an active team."""
    team, _ = await _load_team(session, caller, team_id)
    team.team_name = payload.team_name
    await session.commit()
    await session.refresh(team)
    return team


async def close_team(session: AsyncSession, caller: CallerIdentity, team_id: UUID) -> HrTeams:
    """Deactivate an empty team."""
    team, department = await _load_team(session, caller, team_id)
    await _assert_nobody_left(
        session,
        department.company_id,
        kind="team",
        assigned=HrEmployeeAssignments.team_id == team_id,
        positioned=HrPositions.team_id == team_id,
    )
    team.is_active = False
    await session.commit()
    await session.refresh(team)
    return team


async def list_teams(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    company_id: UUID | None = None,
    department_id: UUID | None = None,
    include_closed: bool = False,
    limit: int = 100,
    offset: int = 0,
) -> list[HrTeams]:
    """List teams of a company the caller may read, active ones by default."""
    scoped = resolve_setup_company(caller, company_id)
    stmt = (
        select(HrTeams)
        .join(HrDepartments, HrDepartments.department_id == HrTeams.department_id)
        .where(HrDepartments.company_id == scoped)
        .order_by(HrTeams.team_name.asc(), HrTeams.team_id.asc())
    )
    if department_id is not None:
        stmt = stmt.where(HrTeams.department_id == department_id)
    if not include_closed:
        stmt = stmt.where(HrTeams.is_active.is_(True))
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())
