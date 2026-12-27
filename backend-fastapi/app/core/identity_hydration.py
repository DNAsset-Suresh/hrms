"""Authoritative PostgreSQL ABAC & active-status hydration for CallerIdentity."""

from __future__ import annotations

from collections import deque
from collections.abc import Sequence
from dataclasses import replace
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity, RoleMappingOverride
from app.db.session import apply_rls_context
from app.models.h1_org import HrBranches, HrDepartments, HrDesignations
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h10_governance import HrRoleMappings


def _collect_department_subtree(
    dept_rows: list[tuple[UUID, UUID | None]], roots: set[UUID]
) -> tuple[UUID, ...]:
    """Compute BFS closure over company departments rooted at caller's departments."""
    if not roots:
        return ()
    children: dict[UUID | None, list[UUID]] = {}
    for dept_id, parent_id in dept_rows:
        children.setdefault(parent_id, []).append(dept_id)

    visited: set[UUID] = set()
    ordered: list[UUID] = []
    queue: deque[UUID] = deque(sorted(roots))
    while queue:
        current = queue.popleft()
        if current in visited:
            continue
        visited.add(current)
        ordered.append(current)
        for child_id in children.get(current, ()):
            if child_id not in visited:
                queue.append(child_id)
    return tuple(ordered)


def _roles_under_several_titles(mappings: Sequence[HrRoleMappings]) -> set[str]:
    titles: dict[str, set[UUID]] = {}
    for mapping in mappings:
        if mapping.role_code is not None:
            titles.setdefault(mapping.role_code, set()).add(mapping.designation_id)
    return {role for role, ids in titles.items() if len(ids) > 1}


async def load_approved_role_mappings(
    session: AsyncSession,
    *,
    company_id: UUID,
    designation_id: UUID | None = None,
    unit_types: tuple[str, ...] = ("BRANCH", "HEAD_OFFICE", "ANY"),
    held_roles: tuple[str, ...] | None = None,
) -> tuple[tuple[RoleMappingOverride, ...], tuple[str, ...]]:
    """Load latest active approved HrRoleMappings as immutable RoleMappingOverride entries."""
    now = datetime.now(UTC)
    stmt = (
        select(HrRoleMappings)
        .join(HrDesignations, HrDesignations.designation_id == HrRoleMappings.designation_id)
        .where(
            HrDesignations.company_id == company_id,
            HrRoleMappings.mapping_status == "APPROVED",
            HrRoleMappings.valid_from <= now,
            or_(HrRoleMappings.valid_until.is_(None), HrRoleMappings.valid_until > now),
            HrRoleMappings.unit_type.in_(unit_types),
        )
        .order_by(HrRoleMappings.version_no.desc(), HrRoleMappings.valid_from.desc())
    )
    if designation_id is not None:
        stmt = stmt.where(HrRoleMappings.designation_id == designation_id)
    mappings = (await session.execute(stmt)).scalars().all()
    if held_roles is not None:
        mappings = [m for m in mappings if m.role_code is None or m.role_code in held_roles]
    # Without a title (policy tester), never mix the rules of two titles for one role.
    mixed = _roles_under_several_titles(mappings) if designation_id is None and held_roles is not None else set()
    overrides_by_role: dict[str, RoleMappingOverride] = {}
    denies: set[str] = set()
    # A mapping for this kind of unit wins over a general (ANY) one, then the newest version.
    for mapping in sorted(mappings, key=lambda m: m.unit_type == "ANY"):
        if mapping.role_code in mixed:
            continue
        # A mapping only restricts or re-scopes a role; it never gives the caller one.
        denied = tuple(str(x) for x in (mapping.denied_classes or []))
        denies.update(denied)
        role_code = mapping.role_code
        if role_code is None or role_code in overrides_by_role:
            continue
        overrides_by_role[role_code] = RoleMappingOverride(
            role_code=role_code,
            scope_code=str(mapping.scope_code),
            allowed_classes=tuple(str(x) for x in (mapping.allowed_classes or [])),
            denied_classes=denied,
            version_no=mapping.version_no,
        )
    return tuple(overrides_by_role.values()), tuple(sorted(denies))


async def _resolve_assignment_unit_types(
    session: AsyncSession, assignments: Sequence[HrEmployeeAssignments]
) -> tuple[str, ...]:
    if not assignments:
        return ("BRANCH", "HEAD_OFFICE", "ANY")
    is_ho = (
        await session.execute(
            select(HrBranches.is_head_office).where(HrBranches.branch_id == assignments[0].branch_id)
        )
    ).scalar_one_or_none()
    return ("HEAD_OFFICE", "ANY") if is_ho else ("BRANCH", "ANY")


async def _hydrate_active_employee(
    session: AsyncSession, base: CallerIdentity, emp: HrEmployees
) -> CallerIdentity:
    assignments = (
        await session.execute(
            select(HrEmployeeAssignments)
            .where(
                HrEmployeeAssignments.employee_id == emp.employee_id,
                HrEmployeeAssignments.valid_until.is_(None),
            )
            .order_by(HrEmployeeAssignments.is_primary.desc(), HrEmployeeAssignments.valid_from.desc())
        )
    ).scalars().all()
    branch_ids = tuple(dict.fromkeys(a.branch_id for a in assignments))
    team_ids = tuple(dict.fromkeys(a.team_id for a in assignments if a.team_id is not None))
    root_depts = {a.department_id for a in assignments if a.department_id is not None}

    dept_rows = (
        await session.execute(
            select(HrDepartments.department_id, HrDepartments.parent_department_id).where(
                HrDepartments.company_id == base.company_id,
                HrDepartments.valid_until.is_(None),
            )
        )
    ).all()
    dept_subtree = _collect_department_subtree([(r[0], r[1]) for r in dept_rows], root_depts)

    primary_desig = assignments[0].designation_id if assignments else None
    unit_types = await _resolve_assignment_unit_types(session, assignments)
    overrides, db_denies = (
        await load_approved_role_mappings(
            session, company_id=base.company_id, designation_id=primary_desig, unit_types=unit_types,
            held_roles=base.roles,
        )
        if primary_desig is not None
        else ((), ())
    )
    merged_denies = tuple(sorted(set(base.explicit_denies) | set(db_denies)))
    return replace(
        base,
        employee_id=emp.employee_id,
        assigned_branch_ids=branch_ids or base.assigned_branch_ids,
        department_subtree_ids=dept_subtree or base.department_subtree_ids,
        team_ids=team_ids or base.team_ids,
        explicit_denies=merged_denies,
        role_mapping_overrides=overrides,
    )


# @nist ac-3 "Hydrate authoritative company/branch/dept/team scope and leaver lock from PG"
async def hydrate_caller_from_db(session: AsyncSession, base: CallerIdentity) -> CallerIdentity:
    """Enrich authenticated CallerIdentity with authoritative PostgreSQL employee & assignment data."""
    if not isinstance(session, AsyncSession):
        return base

    await apply_rls_context(session, company_id=base.company_id, branch_ids=["*"], bypass_rls=False)
    emp = (
        await session.execute(
            select(HrEmployees)
            .where(HrEmployees.company_id == base.company_id, HrEmployees.user_id == base.user_id)
            .order_by((HrEmployees.employee_status != "SEPARATED").desc(), HrEmployees.joining_date.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if emp is None:
        return base
    if emp.employee_status == "SEPARATED":
        return replace(base, employee_id=emp.employee_id, is_active=False)
    return await _hydrate_active_employee(session, base, emp)
