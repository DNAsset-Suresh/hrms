"""Job titles: names and categories only, never permissions (HR-FR-003, ADR-0027)."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, NotFoundError
from app.models.h1_org import HrDesignations, HrGrades
from app.models.h2_employees import HrEmployeeAssignments
from app.schemas.org import DesignationCreate, DesignationUpdate
from app.services.organisation.setup_scope import can_set_up_any_company, resolve_setup_company


async def _check_grade(session: AsyncSession, company_id: UUID, grade_id: UUID | None) -> None:
    if grade_id is None:
        return
    found = (
        await session.execute(
            select(HrGrades.grade_id).where(HrGrades.grade_id == grade_id, HrGrades.company_id == company_id)
        )
    ).scalar_one_or_none()
    if found is None:
        raise NotFoundError("Grade")


async def create_designation(
    session: AsyncSession, caller: CallerIdentity, payload: DesignationCreate
) -> HrDesignations:
    """Create a job title. It grants no permission and writes no role mapping."""
    company_id = resolve_setup_company(caller, payload.company_id)
    code = payload.designation_code.upper()
    existing = (
        await session.execute(
            select(HrDesignations.designation_id).where(
                HrDesignations.company_id == company_id,
                HrDesignations.designation_code == code,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise ConflictError("Designation code already exists for this company.")
    await _check_grade(session, company_id, payload.default_grade_id)
    designation = HrDesignations(
        company_id=company_id,
        designation_code=code,
        title=payload.title,
        title_ta=payload.title_ta,
        role_category=payload.role_category,
        default_grade_id=payload.default_grade_id,
        is_active=True,
        created_by_user_id=caller.user_id,
    )
    session.add(designation)
    await session.commit()
    await session.refresh(designation)
    return designation


async def list_designations(
    session: AsyncSession, company_id: UUID, *, limit: int = 100, offset: int = 0
) -> list[HrDesignations]:
    """List designations in a company with deterministic ordering and pagination bounds."""
    stmt = (
        select(HrDesignations)
        .where(HrDesignations.company_id == company_id)
        .order_by(HrDesignations.designation_code.asc())
        .limit(limit)
        .offset(offset)
    )
    return list((await session.execute(stmt)).scalars().all())


async def _load_for_change(
    session: AsyncSession, caller: CallerIdentity, designation_id: UUID
) -> HrDesignations:
    stmt = select(HrDesignations).where(HrDesignations.designation_id == designation_id)
    if not can_set_up_any_company(caller):
        stmt = stmt.where(HrDesignations.company_id == caller.company_id)
    designation = (await session.execute(stmt.with_for_update())).scalar_one_or_none()
    if designation is None:
        raise NotFoundError("Designation")
    return designation


async def update_designation(
    session: AsyncSession, caller: CallerIdentity, designation_id: UUID, payload: DesignationUpdate
) -> HrDesignations:
    """Change a title's names, category or default grade. The code never changes."""
    designation = await _load_for_change(session, caller, designation_id)
    changes = payload.model_dump(exclude_unset=True)
    await _check_grade(session, designation.company_id, changes.get("default_grade_id"))
    for field, value in changes.items():
        if value is None and field in {"title", "role_category"}:
            continue
        setattr(designation, field, value)
    await session.commit()
    await session.refresh(designation)
    return designation


async def close_designation(
    session: AsyncSession, caller: CallerIdentity, designation_id: UUID
) -> HrDesignations:
    """Retire a title: holders keep it, and nobody else can be given it."""
    designation = await _load_for_change(session, caller, designation_id)
    designation.is_active = False
    await session.commit()
    await session.refresh(designation)
    return designation


async def assert_designation_assignable(
    session: AsyncSession,
    company_id: UUID,
    designation_id: UUID,
    *,
    held_by_employee_id: UUID | None = None,
    held_id: UUID | None = None,
) -> None:
    """Refuse a title from another company, or a retired one the person does not already hold."""
    active = (
        await session.execute(
            select(HrDesignations.is_active).where(
                HrDesignations.designation_id == designation_id,
                HrDesignations.company_id == company_id,
            )
            # Holds off a retire until this assignment is saved.
            .with_for_update(read=True)
        )
    ).scalar_one_or_none()
    if active is None:
        raise NotFoundError("Designation")
    if active or designation_id == held_id:
        return
    if held_by_employee_id is not None and await _holds(session, held_by_employee_id, designation_id):
        return
    raise ConflictError("This job title is retired and cannot be given to anyone new.", code="DESIGNATION_RETIRED")


async def _holds(session: AsyncSession, employee_id: UUID, designation_id: UUID) -> bool:
    row = (
        await session.execute(
            select(HrEmployeeAssignments.assignment_id)
            .where(
                HrEmployeeAssignments.employee_id == employee_id,
                HrEmployeeAssignments.designation_id == designation_id,
                HrEmployeeAssignments.valid_until.is_(None),
            )
            .limit(1)
        )
    ).scalar_one_or_none()
    return row is not None
