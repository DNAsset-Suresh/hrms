"""Submodule B3.2 — Designations, grades, positions, reporting lines & org chart (Module H1)."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, NotFoundError, ValidationAppError
from app.models.h1_org import (
    HrBranches,
    HrDepartments,
    HrDesignations,
    HrGrades,
    HrPositions,
    HrReportingLines,
)
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.org import (
    DesignationCreate,
    GradeCreate,
    GradeOut,
    OrgChartEdge,
    OrgChartNode,
    OrgChartResponse,
    PositionCreate,
    ReportingLineCloseRequest,
    ReportingLineCreate,
)
from app.services.outbox import enqueue_outbox_event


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


async def create_designation(
    session: AsyncSession, caller: CallerIdentity, payload: DesignationCreate
) -> HrDesignations:
    """Create a designation title (grants zero permissions under HR-FR-003)."""
    code = payload.designation_code.upper()
    existing = (
        await session.execute(
            select(HrDesignations.designation_id).where(
                HrDesignations.company_id == payload.company_id,
                HrDesignations.designation_code == code,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise ConflictError("Designation code already exists for this company.")

    designation = HrDesignations(
        company_id=payload.company_id,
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


async def create_grade(session: AsyncSession, caller: CallerIdentity, payload: GradeCreate) -> HrGrades:
    """Create a compensation grade band for a company."""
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


async def create_position(
    session: AsyncSession, caller: CallerIdentity, payload: PositionCreate
) -> HrPositions:
    """Create an organisational headcount position and emit PositionChanged outbox event."""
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


async def create_reporting_line(
    session: AsyncSession, caller: CallerIdentity, payload: ReportingLineCreate
) -> HrReportingLines:
    """Create a SOLID or DOTTED reporting line, guarding SOLID cycles in company scope."""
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


async def _fetch_org_chart_rows(session: AsyncSession, caller: CallerIdentity) -> Sequence[Any]:
    stmt = (
        select(
            HrEmployees.employee_id,
            HrEmployees.employee_number,
            HrEmployees.first_name,
            HrEmployees.last_name,
            HrDesignations.title,
            HrBranches.branch_id,
            HrBranches.branch_name,
            HrDepartments.department_name,
        )
        .join(
            HrEmployeeAssignments,
            (HrEmployeeAssignments.employee_id == HrEmployees.employee_id)
            & (HrEmployeeAssignments.is_primary.is_(True))
            & (HrEmployeeAssignments.valid_until.is_(None)),
        )
        .join(HrDesignations, HrDesignations.designation_id == HrEmployeeAssignments.designation_id)
        .join(HrBranches, HrBranches.branch_id == HrEmployeeAssignments.branch_id)
        .outerjoin(HrDepartments, HrDepartments.department_id == HrEmployeeAssignments.department_id)
        .where(HrEmployees.company_id == caller.company_id, HrEmployees.employee_status != "SEPARATED")
        .order_by(HrEmployees.employee_number.asc())
    )
    if "BRANCH_MANAGER" in caller.roles and caller.assigned_branch_ids and "HR_ADMIN" not in caller.roles:
        stmt = stmt.where(HrBranches.branch_id.in_(caller.assigned_branch_ids))
    return (await session.execute(stmt)).all()


# @nist ac-3 "Enforce caller branch ABAC scope on directory org-chart projection"
async def get_org_chart(session: AsyncSession, caller: CallerIdentity) -> OrgChartResponse:
    """Build directory-only org chart filtered by caller ABAC scope (HR-FSD-005)."""
    rows = await _fetch_org_chart_rows(session, caller)
    visible_ids = {r.employee_id for r in rows}
    nodes = [
        OrgChartNode(
            employee_id=r.employee_id,
            employee_number=r.employee_number,
            display_name=f"{r.first_name} {r.last_name}".strip(),
            designation_title=r.title,
            branch_id=r.branch_id,
            branch_name=r.branch_name,
            department_name=r.department_name,
        )
        for r in rows
    ]
    if not visible_ids:
        return OrgChartResponse(nodes=nodes, edges=[])

    edges_raw = (
        await session.execute(
            select(HrReportingLines).where(
                HrReportingLines.valid_until.is_(None),
                HrReportingLines.employee_id.in_(visible_ids),
                HrReportingLines.manager_employee_id.in_(visible_ids),
            )
        )
    ).scalars().all()
    edges = [
        OrgChartEdge(
            employee_id=e.employee_id,
            manager_employee_id=e.manager_employee_id,
            line_type=e.line_type,  # type: ignore[arg-type]
            purpose_code=e.purpose_code,
        )
        for e in edges_raw
    ]
    return OrgChartResponse(nodes=nodes, edges=edges)
