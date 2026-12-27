"""Positions as budgeted seats: create, edit, freeze, unfreeze, close and list (HR-FR-004)."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, NotFoundError, ValidationAppError
from app.models.h1_org import HrBranches, HrDepartments, HrDesignations, HrGrades, HrPositions, HrTeams
from app.schemas.org import PositionCreate, PositionOut, PositionUpdate
from app.services.organisation.departments import assert_unit_accepts_people
from app.services.organisation.designations import assert_designation_assignable
from app.services.organisation.seats import (
    Holding,
    derive_status,
    load_holdings,
    lock_position,
    seat_today,
    store_status,
)
from app.services.organisation.setup_scope import can_set_up_any_company, resolve_setup_company
from app.services.organisation.shared_offices import load_branch_in_company
from app.services.outbox import enqueue_outbox_event


def to_position_out(position: HrPositions, holdings: list[Holding]) -> PositionOut:
    """A vacant seat with a promised holder is reported as reserved."""
    out = PositionOut.model_validate(position)
    return out.model_copy(update={"reserved": position.position_status == "VACANT" and bool(holdings)})


async def _holders(session: AsyncSession, position: HrPositions) -> list[Holding]:
    found = await load_holdings(session, position.company_id, [position.position_id], seat_today())
    return found.get(position.position_id, [])


async def _load_managed(session: AsyncSession, caller: CallerIdentity, position_id: UUID) -> HrPositions:
    company_id = None if can_set_up_any_company(caller) else caller.company_id
    return await lock_position(session, position_id, company_id)


async def _serialise_reporting_edits(session: AsyncSession, position_id: UUID) -> None:
    """One reporting change per company at a time, so two edits cannot together form a loop."""
    company_id = await session.scalar(
        select(HrPositions.company_id).where(HrPositions.position_id == position_id)
    )
    await session.execute(select(func.pg_advisory_xact_lock(func.hashtext(f"reports-to:{company_id}"))))


async def _check_grade(session: AsyncSession, company_id: UUID, grade_id: UUID) -> None:
    found = await session.scalar(
        select(HrGrades.grade_id).where(HrGrades.grade_id == grade_id, HrGrades.company_id == company_id)
    )
    if found is None:
        raise NotFoundError("Grade")


async def _check_reports_to(
    session: AsyncSession, company_id: UUID, parent_id: UUID, position_id: UUID | None = None
) -> None:
    """The reporting position must be an open seat of this company and must not loop back."""
    await lock_position(session, parent_id, company_id)  # so it cannot be closed meanwhile
    stmt = select(HrPositions.position_id, HrPositions.reports_to_position_id, HrPositions.position_status)
    rows = (await session.execute(stmt.where(HrPositions.company_id == company_id))).all()
    seats = {row[0]: (row[1], row[2]) for row in rows}
    if parent_id not in seats:
        raise NotFoundError("Reporting position")
    if seats[parent_id][1] == "CLOSED":
        raise ValidationAppError("A position cannot report to a closed position.", code="INVALID_REPORTS_TO")
    cursor: UUID | None = parent_id
    seen: set[UUID] = set()
    while cursor is not None and cursor not in seen:
        if cursor == position_id:
            raise ConflictError("This would make positions report in a loop.", code="REPORTING_CYCLE")
        seen.add(cursor)
        cursor = seats.get(cursor, (None, ""))[0]


async def _resolve_links(session: AsyncSession, company_id: UUID, payload: PositionCreate) -> UUID | None:
    """Check every linked record belongs to the company; return the grade to store."""
    await load_branch_in_company(session, payload.branch_id, company_id)
    await assert_unit_accepts_people(
        session, branch_id=payload.branch_id, department_id=payload.department_id, team_id=payload.team_id
    )
    await assert_designation_assignable(session, company_id, payload.designation_id)
    if payload.reports_to_position_id is not None:
        await _check_reports_to(session, company_id, payload.reports_to_position_id)
    if payload.grade_id is not None:
        await _check_grade(session, company_id, payload.grade_id)
        return payload.grade_id
    default: UUID | None = await session.scalar(
        select(HrDesignations.default_grade_id).where(HrDesignations.designation_id == payload.designation_id)
    )
    return default


def _announce(session: AsyncSession, position: HrPositions) -> None:
    enqueue_outbox_event(
        session,
        aggregate_type="POSITION",
        aggregate_id=position.position_id,
        event_type="PositionChanged",
        payload={"position_id": position.position_id, "position_status": position.position_status},
    )


async def create_position(session: AsyncSession, caller: CallerIdentity, payload: PositionCreate) -> PositionOut:
    """Create one seat. It starts vacant, or frozen if asked."""
    company_id = resolve_setup_company(caller, payload.company_id)
    grade_id = await _resolve_links(session, company_id, payload)
    code = payload.position_code.upper()
    if await session.scalar(select(HrPositions.position_id).where(HrPositions.position_code == code)):
        raise ConflictError("Position code already exists.")
    position = HrPositions(
        **payload.model_dump(exclude={"company_id", "position_code", "grade_id"}),
        company_id=company_id,
        position_code=code,
        grade_id=grade_id,
        created_by_user_id=caller.user_id,
    )
    session.add(position)
    await session.flush()
    _announce(session, position)
    await session.commit()
    await session.refresh(position)
    return to_position_out(position, [])


async def update_position(
    session: AsyncSession, caller: CallerIdentity, position_id: UUID, payload: PositionUpdate
) -> PositionOut:
    """Change a seat's grade or reporting position; an omitted field is left alone."""
    if "reports_to_position_id" in payload.model_fields_set:
        await _serialise_reporting_edits(session, position_id)
    position = await _load_managed(session, caller, position_id)
    if position.position_status == "CLOSED":
        raise ConflictError("This position is closed.", code="POSITION_CLOSED")
    if "grade_id" in payload.model_fields_set:
        if payload.grade_id is not None:
            await _check_grade(session, position.company_id, payload.grade_id)
        position.grade_id = payload.grade_id
    if "reports_to_position_id" in payload.model_fields_set:
        parent = payload.reports_to_position_id
        if parent is not None:
            await _check_reports_to(session, position.company_id, parent, position.position_id)
        position.reports_to_position_id = parent
    _announce(session, position)
    holders = await _holders(session, position)
    await session.commit()
    await session.refresh(position)
    return to_position_out(position, holders)


async def freeze_position(session: AsyncSession, caller: CallerIdentity, position_id: UUID) -> PositionOut:
    """Freeze a seat nobody holds or is promised."""
    position = await _load_managed(session, caller, position_id)
    holders = await _holders(session, position)
    if position.position_status == "CLOSED":
        raise ConflictError("This position is closed.", code="POSITION_CLOSED")
    if holders:
        raise ConflictError("Only a vacant, unreserved position can be frozen.", code="POSITION_NOT_VACANT")
    store_status(session, position, "FROZEN")
    await session.commit()
    await session.refresh(position)
    return to_position_out(position, [])


async def unfreeze_position(session: AsyncSession, caller: CallerIdentity, position_id: UUID) -> PositionOut:
    position = await _load_managed(session, caller, position_id)
    if position.position_status != "FROZEN":
        raise ConflictError("This position is not frozen.", code="POSITION_NOT_FROZEN")
    holders = await _holders(session, position)
    store_status(session, position, derive_status("VACANT", holders, seat_today()))
    await session.commit()
    await session.refresh(position)
    return to_position_out(position, holders)


async def _assert_not_referenced(session: AsyncSession, position_id: UUID) -> None:
    """A seat that others point at as head, lead or manager must be replaced there first."""
    today = seat_today()
    open_department = (HrDepartments.valid_until.is_(None)) | (HrDepartments.valid_until > today)
    checks = (
        select(HrBranches.branch_id).where(HrBranches.branch_manager_position_id == position_id),
        select(HrDepartments.department_id).where(HrDepartments.head_position_id == position_id, open_department),
        select(HrTeams.team_id).where(HrTeams.lead_position_id == position_id, HrTeams.is_active.is_(True)),
        select(HrPositions.position_id).where(
            HrPositions.reports_to_position_id == position_id, HrPositions.position_status != "CLOSED"
        ),
    )
    for check in checks:
        if await session.scalar(check.limit(1)) is not None:
            raise ConflictError(
                "Remove this position as a manager, head, lead or reporting position first.",
                code="POSITION_IN_USE",
            )


async def close_position(session: AsyncSession, caller: CallerIdentity, position_id: UUID) -> PositionOut:
    """Close a seat that nobody holds. It is kept in history."""
    position = await _load_managed(session, caller, position_id)
    if await _holders(session, position):
        raise ConflictError(
            "Move the employee out of this position before closing it.", code="POSITION_HAS_ACTIVE_EMPLOYEES"
        )
    await _assert_not_referenced(session, position_id)
    store_status(session, position, "CLOSED")
    await session.commit()
    await session.refresh(position)
    return to_position_out(position, [])


async def list_positions(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    company_id: UUID | None = None,
    branch_id: UUID | None = None,
    department_id: UUID | None = None,
    position_status: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[PositionOut]:
    """List a company's seats with optional branch, department and status filters."""
    owner = resolve_setup_company(caller, company_id)
    stmt = select(HrPositions).where(HrPositions.company_id == owner).order_by(HrPositions.position_code.asc())
    if branch_id is not None:
        stmt = stmt.where(HrPositions.branch_id == branch_id)
    if department_id is not None:
        stmt = stmt.where(HrPositions.department_id == department_id)
    if position_status is not None:
        stmt = stmt.where(HrPositions.position_status == position_status.upper())
    positions = list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())
    ids = [p.position_id for p in positions]
    holdings = await load_holdings(session, owner, ids, seat_today()) if ids else {}
    return [to_position_out(p, holdings.get(p.position_id, [])) for p in positions]
