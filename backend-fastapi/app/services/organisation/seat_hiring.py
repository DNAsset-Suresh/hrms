"""Seat checks for hiring requests, offers and district managers (HR-FR-004, ADR-0029)."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ConflictError, ValidationAppError
from app.models.h1_org import HrBranches, HrPositions
from app.models.h2_employees import HrEmployees
from app.models.h3_talent import HrOffers, HrRequisitions
from app.services.organisation.seats import (
    SeatClaim,
    claim_seat,
    load_holdings,
    lock_position,
    mismatch,
    seat_today,
)


async def _assert_free(session: AsyncSession, position: HrPositions) -> None:
    if position.position_status == "CLOSED":
        raise ConflictError("This position is closed.", code="POSITION_CLOSED")
    if position.position_status == "FROZEN":
        raise ConflictError("This position is frozen and cannot be filled.", code="POSITION_FROZEN")
    held = await load_holdings(session, position.company_id, [position.position_id], seat_today())
    if held:
        raise ConflictError("This position is already held or reserved.", code="POSITION_NOT_VACANT")


async def assert_seat_recruitable(
    session: AsyncSession,
    position: HrPositions,
    *,
    branch_id: UUID,
    department_id: UUID | None,
    designation_id: UUID | None,
    headcount: int,
) -> None:
    """A request for an existing seat is for one person, and for a seat nobody holds."""
    await _assert_free(session, position)
    if headcount != 1:
        raise ValidationAppError("A position holds one person.", code="POSITION_HOLDS_ONE")
    if branch_id != position.branch_id:
        raise mismatch("The position belongs to a different branch.")
    if department_id and position.department_id and department_id != position.department_id:
        raise mismatch("The position belongs to a different department.")
    if designation_id and designation_id != position.designation_id:
        raise mismatch("The position is for a different designation.")


async def assert_seat_offerable(
    session: AsyncSession, company_id: UUID, position_id: UUID | None, designation_id: UUID
) -> None:
    """No offer is made for a different job, or for a seat since frozen, closed or taken."""
    if position_id is None:
        return
    position = await lock_position(session, position_id, company_id)
    await _assert_free(session, position)
    if designation_id != position.designation_id:
        raise mismatch("The position is for a different designation.")


async def claim_offer_seat(
    session: AsyncSession, company_id: UUID, offer: HrOffers, requisition: HrRequisitions, emp: HrEmployees
) -> tuple[UUID | None, UUID | None]:
    """Reserve the requisition's seat for an accepted offer; return the joiner's department and team."""
    return await claim_seat(
        session,
        SeatClaim(
            position_id=requisition.position_id,
            branch_id=requisition.branch_id,
            designation_id=offer.designation_id,
            valid_from=offer.proposed_joining_date,
            department_id=requisition.department_id,
            company_id=company_id,
            employee_id=emp.employee_id,
        ),
    )


async def assert_manager_seat(session: AsyncSession, branch: HrBranches, position_id: UUID) -> None:
    """The district manager position is an open seat of that branch (HR-FR-054)."""
    position = await lock_position(session, position_id, branch.company_id)
    if position.branch_id != branch.branch_id:
        raise mismatch("The position belongs to a different branch.")
    if position.position_status == "CLOSED":
        raise ConflictError("This position is closed.", code="POSITION_CLOSED")
