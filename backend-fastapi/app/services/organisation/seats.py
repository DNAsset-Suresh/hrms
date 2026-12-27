"""Seat rules: who may take a position and what its status is (HR-FR-004, ADR-0028 to 0030).

Every route that puts a person into or takes a person out of a position goes through here.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta, timezone
from typing import cast
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ConflictError, NotFoundError, ValidationAppError
from app.db.session import apply_rls_context, company_wide_rls
from app.models.h1_org import HrPositions
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.schemas.employees import AssignmentCreate, EmployeeCreate
from app.services.outbox import enqueue_outbox_event

# Indian Standard Time has no daylight saving, so a fixed offset needs no time-zone database.
_BUSINESS_ZONE = timezone(timedelta(hours=5, minutes=30))


@dataclass(frozen=True)
class Holding:
    """A current or future assignment of a not-separated employee to a seat."""

    assignment_id: UUID
    employee_id: UUID
    employee_status: str
    valid_from: date
    valid_until: date | None


@dataclass(frozen=True)
class SeatClaim:
    """What an assignment about to be written looks like."""

    position_id: UUID | None
    branch_id: UUID
    designation_id: UUID
    valid_from: date
    department_id: UUID | None = None
    team_id: UUID | None = None
    company_id: UUID | None = None
    employee_id: UUID | None = None
    replaces_assignment_id: UUID | None = None


def seat_today() -> date:
    """Return today's date where the business runs."""
    return datetime.now(_BUSINESS_ZONE).date()


def seat_claim(
    payload: AssignmentCreate | EmployeeCreate,
    company_id: UUID,
    employee_id: UUID,
    valid_from: date,
    replaced: HrEmployeeAssignments | None = None,
) -> SeatClaim:
    """Describe the assignment an employee or assignment request is about to write."""
    return SeatClaim(
        position_id=payload.position_id,
        branch_id=payload.branch_id,
        designation_id=payload.designation_id,
        valid_from=valid_from,
        department_id=payload.department_id,
        team_id=payload.team_id,
        company_id=company_id,
        employee_id=employee_id,
        replaces_assignment_id=replaced.assignment_id if replaced else None,
    )


def derive_status(current: str, holdings: Iterable[Holding], on_date: date) -> str:
    """FROZEN and CLOSED are set by people; FILLED and VACANT follow the holder."""
    if current in {"FROZEN", "CLOSED"}:
        return current
    for held in holdings:
        started = held.valid_from <= on_date and (held.valid_until is None or held.valid_until >= on_date)
        if started and held.employee_status != "PRE_JOINING":
            return "FILLED"
    return "VACANT"


async def load_holdings(
    session: AsyncSession, company_id: UUID, position_ids: list[UUID], on_date: date
) -> dict[UUID, list[Holding]]:
    """Return current and promised holders for each position, across the company's branches."""
    stmt = (
        select(
            HrEmployeeAssignments.position_id,
            HrEmployeeAssignments.assignment_id,
            HrEmployeeAssignments.employee_id,
            HrEmployees.employee_status,
            HrEmployeeAssignments.valid_from,
            HrEmployeeAssignments.valid_until,
        )
        .join(HrEmployees, HrEmployees.employee_id == HrEmployeeAssignments.employee_id)
        .where(
            HrEmployeeAssignments.position_id.in_(position_ids),
            HrEmployees.employee_status != "SEPARATED",
            or_(HrEmployeeAssignments.valid_until.is_(None), HrEmployeeAssignments.valid_until >= on_date),
        )
    )
    found: dict[UUID, list[Holding]] = {}
    async with company_wide_rls(session, company_id):
        for row in (await session.execute(stmt)).all():
            found.setdefault(cast(UUID, row[0]), []).append(Holding(row[1], row[2], row[3], row[4], row[5]))
    return found


async def lock_position(session: AsyncSession, position_id: UUID, company_id: UUID | None) -> HrPositions:
    """Lock the seat row so two requests cannot take it at the same time."""
    stmt = select(HrPositions).where(HrPositions.position_id == position_id)
    if company_id is not None:
        stmt = stmt.where(HrPositions.company_id == company_id)
    stmt = stmt.with_for_update().execution_options(populate_existing=True)
    position = (await session.execute(stmt)).scalar_one_or_none()
    if position is None:
        raise NotFoundError("Position")
    return position


def mismatch(message: str) -> ValidationAppError:
    return ValidationAppError(message, code="POSITION_MISMATCH")


def assert_seat_free(position: HrPositions, holdings: list[Holding], claim: SeatClaim) -> None:
    """Refuse a closed or frozen seat, or one somebody else holds or is promised."""
    if position.position_status == "CLOSED":
        raise ConflictError("This position is closed.", code="POSITION_CLOSED")
    continuing = any(h.assignment_id == claim.replaces_assignment_id for h in holdings)
    if position.position_status == "FROZEN" and not continuing:
        raise ConflictError("This position is frozen and cannot be filled.", code="POSITION_FROZEN")
    for held in holdings:
        if held.assignment_id == claim.replaces_assignment_id:
            continue
        if claim.employee_id == held.employee_id and held.valid_until is not None:
            continue
        if held.valid_until is None or held.valid_until >= claim.valid_from:
            raise ConflictError("This position is already held or reserved.", code="POSITION_OCCUPIED")


def _assert_matches(position: HrPositions, claim: SeatClaim) -> None:
    if claim.branch_id != position.branch_id:
        raise mismatch("The position belongs to a different branch.")
    if claim.designation_id != position.designation_id:
        raise mismatch("The position is for a different designation.")
    if position.department_id and claim.department_id and claim.department_id != position.department_id:
        raise mismatch("The position belongs to a different department.")
    if position.team_id and claim.team_id and claim.team_id != position.team_id:
        raise mismatch("The position belongs to a different team.")


async def _claimant(session: AsyncSession, employee_id: UUID | None) -> UUID:
    """Return the claiming employee's company; a person who has left cannot take a seat."""
    stmt = select(HrEmployees.company_id, HrEmployees.employee_status)
    row = (await session.execute(stmt.where(HrEmployees.employee_id == employee_id))).one_or_none()
    if row is None:
        raise NotFoundError("Employee")
    if row[1] == "SEPARATED":
        raise ConflictError("This employee has left the company.", code="EMPLOYEE_SEPARATED")
    return cast(UUID, row[0])


async def _lock_for_claim(session: AsyncSession, claim: SeatClaim, company_id: UUID) -> HrPositions:
    """Lock the claimed seat, and the one being left, in one fixed order to avoid deadlocks."""
    assert claim.position_id is not None
    left: UUID | None = None
    if claim.replaces_assignment_id is not None:
        left = await session.scalar(
            select(HrEmployeeAssignments.position_id).where(
                HrEmployeeAssignments.assignment_id == claim.replaces_assignment_id
            )
        )
    locked = {
        position_id: await lock_position(session, position_id, company_id)
        for position_id in sorted({claim.position_id, left or claim.position_id})
    }
    return locked[claim.position_id]


async def _assert_no_past_overlap(session: AsyncSession, claim: SeatClaim, company_id: UUID) -> None:
    """A back-dated claim must not overlap somebody who held the seat then."""
    stmt = select(HrEmployeeAssignments.assignment_id).where(
        HrEmployeeAssignments.position_id == claim.position_id,
        HrEmployeeAssignments.employee_id != claim.employee_id,
        HrEmployeeAssignments.valid_until < seat_today(),
        HrEmployeeAssignments.valid_until >= claim.valid_from,
    )
    async with company_wide_rls(session, company_id):
        if await session.scalar(stmt.limit(1)) is not None:
            raise ConflictError("Somebody else held this position then.", code="POSITION_OCCUPIED")


async def claim_seat(session: AsyncSession, claim: SeatClaim) -> tuple[UUID | None, UUID | None]:
    """Check an assignment may take its seat; return its department and team, filled from the seat."""
    if claim.position_id is None:
        return claim.department_id, claim.team_id
    owner = await _claimant(session, claim.employee_id)
    company_id = claim.company_id or owner
    position = await _lock_for_claim(session, claim, company_id)
    holdings = await load_holdings(session, company_id, [position.position_id], seat_today())
    held = holdings.get(position.position_id, [])
    assert_seat_free(position, held, claim)
    continuing = any(h.assignment_id == claim.replaces_assignment_id for h in held)
    if not continuing:
        if claim.valid_from < position.valid_from:
            raise ConflictError("This position does not start until later.", code="POSITION_NOT_YET_VALID")
        await _assert_no_past_overlap(session, claim, company_id)
    _assert_matches(position, claim)
    return claim.department_id or position.department_id, claim.team_id or position.team_id


async def resolve_move_seat(
    session: AsyncSession, current: HrEmployeeAssignments | None, claim: SeatClaim
) -> tuple[UUID | None, UUID | None, UUID | None]:
    """Return (position, department, team) for a move: claim a named seat, or keep a matching one."""
    if claim.position_id is not None:
        department_id, team_id = await claim_seat(session, claim)
        return claim.position_id, department_id, team_id
    if current is None or current.position_id is None:
        return None, claim.department_id, claim.team_id
    unchanged = (current.branch_id, current.department_id, current.designation_id) == (
        claim.branch_id,
        claim.department_id,
        claim.designation_id,
    )
    seat_team = await session.scalar(
        select(HrPositions.team_id).where(HrPositions.position_id == current.position_id)
    )
    if not (unchanged and (seat_team is None or seat_team == claim.team_id)):
        return None, claim.department_id, claim.team_id
    await claim_seat(session, replace(claim, position_id=current.position_id))
    return current.position_id, claim.department_id, claim.team_id


def store_status(session: AsyncSession, position: HrPositions, status: str) -> bool:
    """Save a changed status and announce it."""
    if position.position_status == status:
        return False
    position.position_status = status
    enqueue_outbox_event(
        session,
        aggregate_type="POSITION",
        aggregate_id=position.position_id,
        event_type="PositionChanged",
        payload={"position_id": position.position_id, "position_status": status},
    )
    return True


async def sync_seats(session: AsyncSession, position_ids: Iterable[UUID | None]) -> None:
    """Recalculate the status of the seats an assignment change touched. The caller commits."""
    wanted = sorted({p for p in position_ids if p is not None})
    if not wanted:
        return
    await session.flush()
    today = seat_today()
    for position_id in wanted:
        position = await lock_position(session, position_id, None)
        holdings = await load_holdings(session, position.company_id, [position_id], today)
        store_status(session, position, derive_status(position.position_status, holdings.get(position_id, []), today))
    await session.flush()


async def refresh_seat_statuses(session: AsyncSession, on_date: date) -> int:
    """Daily pass: apply starts and last days that have now arrived. Returns the number changed.

    One seat is locked and committed at a time, so the pass cannot deadlock a move or an exit.
    """
    await apply_rls_context(session, bypass_rls=True)
    stmt = select(HrPositions.position_id).where(HrPositions.position_status.in_(("VACANT", "FILLED")))
    changed = 0
    for position_id in (await session.execute(stmt.order_by(HrPositions.position_id))).scalars().all():
        position = await lock_position(session, position_id, None)
        holdings = await load_holdings(session, position.company_id, [position_id], on_date)
        status = derive_status(position.position_status, holdings.get(position_id, []), on_date)
        changed += store_status(session, position, status)
        await session.commit()
    return changed
