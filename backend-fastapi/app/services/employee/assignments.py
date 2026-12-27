"""End a second (non-primary) assignment so its position is released (HR-FR-004)."""

from __future__ import annotations

from datetime import date
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, NotFoundError, ValidationAppError
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.services.organisation.seats import sync_seats
from app.services.outbox import enqueue_outbox_event


async def end_assignment(
    session: AsyncSession,
    caller: CallerIdentity,
    employee_id: UUID,
    assignment_id: UUID,
    valid_until: date,
) -> HrEmployeeAssignments:
    """Set the last day of a second assignment. A primary one ends by move or exit."""
    assignment = (
        await session.execute(
            select(HrEmployeeAssignments)
            .join(HrEmployees, HrEmployees.employee_id == HrEmployeeAssignments.employee_id)
            .where(
                HrEmployeeAssignments.assignment_id == assignment_id,
                HrEmployeeAssignments.employee_id == employee_id,
                HrEmployees.company_id == caller.company_id,
            )
            .with_for_update(of=HrEmployeeAssignments)
        )
    ).scalar_one_or_none()
    if assignment is None:
        raise NotFoundError("Assignment")
    if assignment.is_primary:
        raise ConflictError(
            "End the main assignment with a transfer or separation.", code="PRIMARY_ASSIGNMENT"
        )
    if assignment.valid_until is not None:
        raise ConflictError("This assignment has already ended.", code="ASSIGNMENT_ENDED")
    if valid_until < assignment.valid_from:
        raise ValidationAppError("The last day cannot be before the start date.")

    assignment.valid_until = valid_until
    await sync_seats(session, [assignment.position_id])
    enqueue_outbox_event(
        session,
        aggregate_type="EMPLOYEE",
        aggregate_id=employee_id,
        event_type="EmployeeAssignmentChanged",
        payload={"employee_id": employee_id, "branch_id": assignment.branch_id},
    )
    await session.commit()
    await session.refresh(assignment)
    return assignment
