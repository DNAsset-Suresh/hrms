"""Submodule B3.2 — Designations, grades, positions, reporting lines & org chart (Module H1)."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import date
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, NotFoundError, ValidationAppError
from app.db.session import apply_rls_context
from app.models.h1_org import (
    HrGrades,
    HrPositions,
    HrReportingLines,
)
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.org import (
    GradeCreate,
    GradeOut,
    PositionCreate,
    ReportingLineCloseRequest,
    ReportingLineCreate,
)
from app.services.organisation.chart import export_org_chart, get_org_chart
from app.services.organisation.departments import assert_unit_accepts_people
from app.services.organisation.designations import assert_designation_assignable
from app.services.organisation.setup_scope import enforce_caller_company_scope
from app.services.organisation.shared_offices import load_branch_in_company
from app.services.outbox import enqueue_outbox_event

__all__ = [
    "assert_position_open_for_requisition",
    "close_reporting_line",
    "create_grade",
    "create_position",
    "create_reporting_line",
    "export_org_chart",
    "get_org_chart",
    "list_grades",
    "list_positions",
    "validate_solid_reporting_cycle",
]


def validate_solid_reporting_cycle(
    active_solid_managers: dict[UUID, UUID],
    *,
    employee_id: UUID,
    manager_employee_id: UUID,
) -> None:
    """Prevent direct self-reporting and multi-hop SOLID reporting cycles (HR-FR-005)."""
    if employee_id == manager_employee_id:
        raise ValidationAppError("An employee cannot report to themselves.")
    visited = {employee_id}
    cursor: UUID | None = manager_employee_id
    while cursor is not None:
        if cursor in visited:
            raise ValidationAppError("Reporting line update would create a reporting cycle.")
        visited.add(cursor)
        cursor = active_solid_managers.get(cursor)


def assert_position_open_for_requisition(position_status: str) -> None:
    """Block hiring requisitions against FROZEN or CLOSED positions (HR-FR-004)."""
    if position_status in {"FROZEN", "CLOSED"}:
        raise ConflictError(f"Cannot raise requisition against a {position_status} position.")


async def create_grade(session: AsyncSession, caller: CallerIdentity, payload: GradeCreate) -> HrGrades:
    """Create a compensation grade band for a company."""
    enforce_caller_company_scope(caller, payload.company_id)
    grade = HrGrades(
        company_id=payload.company_id,
        grade_code=payload.grade_code.upper(),
        band_min=payload.band_min,
        band_max=payload.band_max,
        currency_code=payload.currency_code.upper(),
        created_by_user_id=caller.user_id,
    )
    session.add(grade)
    await session.commit()
    await session.refresh(grade)
    return grade


# @nist ac-6 "Mask payroll band bounds unless caller holds payroll.view"
async def list_grades(
    session: AsyncSession,
    caller: CallerIdentity,
    company_id: UUID,
    *,
    limit: int = 100,
    offset: int = 0,
) -> list[GradeOut]:
    """List company grades, masking band_min/band_max for non-payroll callers."""
    stmt = (
        select(HrGrades)
        .where(HrGrades.company_id == company_id)
        .order_by(HrGrades.grade_code.asc())
        .limit(limit)
        .offset(offset)
    )
    grades = (await session.execute(stmt)).scalars().all()
    can_view_bands = (
        evaluate_policy(
            caller,
            ResourceContext(
                resource_type="GRADE_BAND",
                company_id=company_id,
                sensitivity_class="RESTRICTED_PAYROLL",
            ),
            "payroll.view",
            channel="API",
            purpose="View grade pay bands",
        ).decision
        == "ALLOW"
    )
    return [
        GradeOut(
            grade_id=g.grade_id,
            company_id=g.company_id,
            grade_code=g.grade_code,
            band_min=g.band_min if can_view_bands else None,
            band_max=g.band_max if can_view_bands else None,
            currency_code=g.currency_code,
        )
        for g in grades
    ]


async def _assert_position_refs_in_company(
    session: AsyncSession, company_id: UUID, payload: PositionCreate
) -> None:
    await load_branch_in_company(session, payload.branch_id, company_id)
    await assert_unit_accepts_people(
        session, branch_id=payload.branch_id, department_id=payload.department_id, team_id=payload.team_id
    )
    await assert_designation_assignable(session, company_id, payload.designation_id)


async def create_position(
    session: AsyncSession, caller: CallerIdentity, payload: PositionCreate
) -> HrPositions:
    """Create an organisational headcount position and emit PositionChanged outbox event."""
    enforce_caller_company_scope(caller, payload.company_id)
    await _assert_position_refs_in_company(session, caller.company_id, payload)
    code = payload.position_code.upper()
    existing = (
        await session.execute(select(HrPositions.position_id).where(HrPositions.position_code == code))
    ).scalar_one_or_none()
    if existing is not None:
        raise ConflictError("Position code already exists.")

    position = HrPositions(
        company_id=payload.company_id,
        position_code=code,
        designation_id=payload.designation_id,
        branch_id=payload.branch_id,
        department_id=payload.department_id,
        team_id=payload.team_id,
        grade_id=payload.grade_id,
        reports_to_position_id=payload.reports_to_position_id,
        position_status=payload.position_status,
        valid_from=payload.valid_from,
        created_by_user_id=caller.user_id,
    )
    session.add(position)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="POSITION",
        aggregate_id=position.position_id,
        event_type="PositionChanged",
        payload={"position_id": position.position_id, "position_status": position.position_status},
    )
    await session.commit()
    await session.refresh(position)
    return position


async def close_position(session: AsyncSession, caller: CallerIdentity, position_id: UUID) -> HrPositions:
    """Close a position that nobody holds, now or from a future date. It is kept in history."""
    position = (
        await session.execute(
            select(HrPositions)
            .where(HrPositions.position_id == position_id, HrPositions.company_id == caller.company_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if position is None:
        raise NotFoundError("Position")
    await apply_rls_context(session, company_id=position.company_id, branch_ids=["*"])
    held = await session.scalar(
        select(HrEmployeeAssignments.assignment_id)
        .where(
            HrEmployeeAssignments.position_id == position_id,
            or_(
                HrEmployeeAssignments.valid_until.is_(None),
                HrEmployeeAssignments.valid_until >= date.today(),
            ),
        )
        .limit(1)
    )
    if held is not None:
        raise ConflictError(
            "Move the employee out of this position before closing it.", code="POSITION_HAS_ACTIVE_EMPLOYEES"
        )
    position.position_status = "CLOSED"
    enqueue_outbox_event(
        session,
        aggregate_type="POSITION",
        aggregate_id=position.position_id,
        event_type="PositionChanged",
        payload={"position_id": position.position_id, "position_status": position.position_status},
    )
    await session.commit()
    await session.refresh(position)
    return position


async def list_positions(
    session: AsyncSession,
    *,
    company_id: UUID,
    branch_id: UUID | None = None,
    department_id: UUID | None = None,
    position_status: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrPositions]:
    """List company positions with optional branch, department, and status filters."""
    stmt = (
        select(HrPositions)
        .where(HrPositions.company_id == company_id)
        .order_by(HrPositions.position_code.asc())
    )
    if branch_id is not None:
        stmt = stmt.where(HrPositions.branch_id == branch_id)
    if department_id is not None:
        stmt = stmt.where(HrPositions.department_id == department_id)
    if position_status is not None:
        stmt = stmt.where(HrPositions.position_status == position_status.upper())
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


def _handle_existing_solid_line(open_lines: Sequence[HrReportingLines], payload: ReportingLineCreate) -> None:
    active_solid = {line.employee_id: line.manager_employee_id for line in open_lines if line.line_type == "SOLID"}
    existing_solid = next(
        (line for line in open_lines if line.employee_id == payload.employee_id and line.line_type == "SOLID"),
        None,
    )
    if existing_solid is not None:
        if not payload.replace_existing_solid:
            raise ConflictError("Employee already has an active SOLID reporting line.")
        existing_solid.valid_until = payload.valid_from
        active_solid.pop(payload.employee_id, None)

    validate_solid_reporting_cycle(
        active_solid,
        employee_id=payload.employee_id,
        manager_employee_id=payload.manager_employee_id,
    )


async def _assert_reporting_employees_in_company(
    session: AsyncSession, company_id: UUID, employee_id: UUID, manager_employee_id: UUID
) -> None:
    target_ids = {employee_id, manager_employee_id}
    found = set(
        (
            await session.execute(
                select(HrEmployees.employee_id).where(
                    HrEmployees.company_id == company_id,
                    HrEmployees.employee_id.in_(target_ids),
                )
            )
        )
        .scalars()
        .all()
    )
    if found != target_ids:
        raise NotFoundError("Employee")


async def create_reporting_line(
    session: AsyncSession, caller: CallerIdentity, payload: ReportingLineCreate
) -> HrReportingLines:
    """Create a SOLID or DOTTED reporting line, guarding SOLID cycles in company scope."""
    await _assert_reporting_employees_in_company(
        session, caller.company_id, payload.employee_id, payload.manager_employee_id
    )
    stmt = (
        select(HrReportingLines)
        .join(HrEmployees, HrEmployees.employee_id == HrReportingLines.employee_id)
        .where(
            HrEmployees.company_id == caller.company_id,
            HrReportingLines.valid_until.is_(None),
        )
        .with_for_update()
    )
    open_lines = (await session.execute(stmt)).scalars().all()
    if payload.line_type == "SOLID":
        _handle_existing_solid_line(open_lines, payload)

    line = HrReportingLines(
        employee_id=payload.employee_id,
        manager_employee_id=payload.manager_employee_id,
        line_type=payload.line_type,
        purpose_code=payload.purpose_code,
        valid_from=payload.valid_from,
        created_by_user_id=caller.user_id,
    )
    session.add(line)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="REPORTING_LINE",
        aggregate_id=line.reporting_line_id,
        event_type="ReportingLineChanged",
        payload={
            "reporting_line_id": line.reporting_line_id,
            "employee_id": line.employee_id,
            "manager_employee_id": line.manager_employee_id,
            "line_type": line.line_type,
        },
    )
    await session.commit()
    await session.refresh(line)
    return line


async def close_reporting_line(
    session: AsyncSession,
    caller: CallerIdentity,
    reporting_line_id: UUID,
    payload: ReportingLineCloseRequest,
) -> HrReportingLines:
    """Close an open reporting line within caller company scope (enforcing SOLID replacement)."""
    line = (
        await session.execute(
            select(HrReportingLines)
            .join(HrEmployees, HrEmployees.employee_id == HrReportingLines.employee_id)
            .where(
                HrReportingLines.reporting_line_id == reporting_line_id,
                HrEmployees.company_id == caller.company_id,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if line is None:
        raise NotFoundError("Reporting line")
    if line.valid_until is not None:
        raise ConflictError("Reporting line is already closed.")
    if line.line_type == "SOLID" and payload.replacement_manager_employee_id is None:
        raise ValidationAppError("Removing a SOLID reporting line requires a replacement manager in the same change.")

    line.valid_until = payload.valid_until
    if line.line_type == "SOLID" and payload.replacement_manager_employee_id is not None:
        replacement = ReportingLineCreate(
            employee_id=line.employee_id,
            manager_employee_id=payload.replacement_manager_employee_id,
            line_type="SOLID",
            valid_from=payload.valid_until,
            replace_existing_solid=False,
        )
        await create_reporting_line(session, caller, replacement)
        await session.refresh(line)
        return line

    await session.commit()
    await session.refresh(line)
    return line
