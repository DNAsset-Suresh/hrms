"""Domain services for Module H1 – Organisation Structure & Board Governance."""

from __future__ import annotations

from datetime import date, datetime, timezone
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, NotFoundError, ValidationAppError
from app.models.h1_org import (
    HrBoardDocuments,
    HrBoardMeetings,
    HrBoardMembers,
    HrBranches,
    HrCompanies,
    HrDepartments,
    HrDesignations,
    HrGrades,
    HrPositions,
    HrReportingLines,
    HrTeams,
)
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.pdp.engine import ResourceContext, evaluate_policy
from app.schemas.org import (
    BoardDocumentCreate,
    BoardMeetingCreate,
    BoardMemberCreate,
    BranchCreate,
    CompanyCreate,
    DepartmentCreate,
    DesignationCreate,
    GradeCreate,
    GradeOut,
    OrgChartEdge,
    OrgChartNode,
    OrgChartResponse,
    PositionCreate,
    ReportingLineCloseRequest,
    ReportingLineCreate,
    TeamCreate,
)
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
    visited: set[UUID] = set()
    if self_department_id is not None:
        visited.add(self_department_id)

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


async def create_company(
    session: AsyncSession, caller: CallerIdentity, payload: CompanyCreate
) -> HrCompanies:
    existing = (
        await session.execute(
            select(HrCompanies).where(
                (HrCompanies.company_code == payload.company_code)
                | (HrCompanies.organisation_id == payload.organisation_id)
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise ConflictError("Company code or shared organisation_id already exists.")

    company = HrCompanies(
        organisation_id=payload.organisation_id,
        company_code=payload.company_code.upper(),
        legal_name=payload.legal_name,
        payroll_currency=payload.payroll_currency.upper(),
        company_status="ACTIVE",
        created_by_user_id=caller.user_id,
    )
    session.add(company)
    await session.commit()
    await session.refresh(company)
    return company


async def list_companies(session: AsyncSession) -> list[HrCompanies]:
    return list((await session.execute(select(HrCompanies))).scalars().all())


async def create_branch(
    session: AsyncSession, caller: CallerIdentity, payload: BranchCreate
) -> HrBranches:
    if payload.is_head_office:
        existing_ho = (
            await session.execute(
                select(HrBranches).where(
                    HrBranches.company_id == payload.company_id,
                    HrBranches.is_head_office.is_(True),
                )
            )
        ).scalar_one_or_none()
        if existing_ho is not None:
            raise ConflictError("Company already has a Head Office branch.")

    duplicate = (
        await session.execute(
            select(HrBranches).where(
                (HrBranches.office_id == payload.office_id)
                | (HrBranches.branch_code == payload.branch_code)
            )
        )
    ).scalar_one_or_none()
    if duplicate is not None:
        raise ConflictError("Branch code or shared office_id is already mapped.")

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
    branch = (
        await session.execute(select(HrBranches).where(HrBranches.branch_id == branch_id))
    ).scalar_one_or_none()
    if branch is None:
        raise NotFoundError("Branch")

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


async def list_branches(session: AsyncSession, company_id: UUID) -> list[HrBranches]:
    return list(
        (await session.execute(select(HrBranches).where(HrBranches.company_id == company_id)))
        .scalars()
        .all()
    )


async def create_department(
    session: AsyncSession, caller: CallerIdentity, payload: DepartmentCreate
) -> HrDepartments:
    branch_depts = (
        await session.execute(
            select(HrDepartments).where(HrDepartments.company_id == payload.company_id)
        )
    ).scalars().all()
    parent_map = {d.department_id: d.parent_department_id for d in branch_depts}
    branch_map = {d.department_id: d.branch_id for d in branch_depts}

    validate_department_tree_link(
        parent_map,
        branch_map=branch_map,
        branch_id=payload.branch_id,
        parent_department_id=payload.parent_department_id,
    )

    duplicate_code = any(
        d.branch_id == payload.branch_id and d.department_code == payload.department_code
        for d in branch_depts
    )
    if duplicate_code:
        raise ConflictError("Department code already exists in this branch.")

    dept = HrDepartments(
        company_id=payload.company_id,
        branch_id=payload.branch_id,
        parent_department_id=payload.parent_department_id,
        department_code=payload.department_code.upper(),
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


async def list_departments(session: AsyncSession, branch_id: UUID | None = None) -> list[HrDepartments]:
    stmt = select(HrDepartments)
    if branch_id is not None:
        stmt = stmt.where(HrDepartments.branch_id == branch_id)
    return list((await session.execute(stmt)).scalars().all())


async def create_team(session: AsyncSession, caller: CallerIdentity, payload: TeamCreate) -> HrTeams:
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


async def create_designation(
    session: AsyncSession, caller: CallerIdentity, payload: DesignationCreate
) -> HrDesignations:
    # HR-FR-003: Designations describe organisational job titles only and grant zero permissions.
    existing = (
        await session.execute(
            select(HrDesignations).where(
                HrDesignations.company_id == payload.company_id,
                HrDesignations.designation_code == payload.designation_code.upper(),
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise ConflictError("Designation code already exists for this company.")

    designation = HrDesignations(
        company_id=payload.company_id,
        designation_code=payload.designation_code.upper(),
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


async def list_designations(session: AsyncSession, company_id: UUID) -> list[HrDesignations]:
    return list(
        (await session.execute(select(HrDesignations).where(HrDesignations.company_id == company_id)))
        .scalars()
        .all()
    )


async def create_grade(session: AsyncSession, caller: CallerIdentity, payload: GradeCreate) -> HrGrades:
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


async def list_grades(
    session: AsyncSession, caller: CallerIdentity, company_id: UUID
) -> list[GradeOut]:
    grades = (
        await session.execute(select(HrGrades).where(HrGrades.company_id == company_id))
    ).scalars().all()
    can_view_pay_bands = (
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
            band_min=g.band_min if can_view_pay_bands else None,
            band_max=g.band_max if can_view_pay_bands else None,
            currency_code=g.currency_code,
        )
        for g in grades
    ]


async def create_position(
    session: AsyncSession, caller: CallerIdentity, payload: PositionCreate
) -> HrPositions:
    existing = (
        await session.execute(
            select(HrPositions).where(HrPositions.position_code == payload.position_code.upper())
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise ConflictError("Position code already exists.")

    position = HrPositions(
        company_id=payload.company_id,
        position_code=payload.position_code.upper(),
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


async def create_reporting_line(
    session: AsyncSession, caller: CallerIdentity, payload: ReportingLineCreate
) -> HrReportingLines:
    open_lines = (
        await session.execute(
            select(HrReportingLines).where(HrReportingLines.valid_until.is_(None))
        )
    ).scalars().all()

    if payload.line_type == "SOLID":
        active_solid = {
            line.employee_id: line.manager_employee_id
            for line in open_lines
            if line.line_type == "SOLID"
        }
        existing_solid = next(
            (l for l in open_lines if l.employee_id == payload.employee_id and l.line_type == "SOLID"),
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
    line = (
        await session.execute(
            select(HrReportingLines).where(HrReportingLines.reporting_line_id == reporting_line_id)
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


async def get_org_chart(session: AsyncSession, caller: CallerIdentity) -> OrgChartResponse:
    """Build directory-only org chart filtered by caller ABAC scope (HR-FSD-005)."""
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
        .where(
            HrEmployees.company_id == caller.company_id,
            HrEmployees.employee_status != "SEPARATED",
        )
    )
    if "BRANCH_MANAGER" in caller.roles and caller.assigned_branch_ids and "HR_ADMIN" not in caller.roles:
        stmt = stmt.where(HrBranches.branch_id.in_(caller.assigned_branch_ids))

    rows = (await session.execute(stmt)).all()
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

    edges_raw = (
        await session.execute(select(HrReportingLines).where(HrReportingLines.valid_until.is_(None)))
    ).scalars().all()
    edges = [
        OrgChartEdge(
            employee_id=e.employee_id,
            manager_employee_id=e.manager_employee_id,
            line_type=e.line_type,  # type: ignore[arg-type]
            purpose_code=e.purpose_code,
        )
        for e in edges_raw
        if e.employee_id in visible_ids and e.manager_employee_id in visible_ids
    ]
    return OrgChartResponse(nodes=nodes, edges=edges)


async def create_board_member(
    session: AsyncSession, caller: CallerIdentity, payload: BoardMemberCreate
) -> HrBoardMembers:
    member = HrBoardMembers(
        company_id=payload.company_id,
        user_id=payload.user_id,
        employee_id=payload.employee_id,
        board_role=payload.board_role,
        committees=payload.committees,
        term_start=payload.term_start,
        term_end=payload.term_end,
        created_by_user_id=caller.user_id,
    )
    session.add(member)
    await session.commit()
    await session.refresh(member)
    return member


async def create_board_meeting(
    session: AsyncSession, caller: CallerIdentity, payload: BoardMeetingCreate
) -> HrBoardMeetings:
    meeting = HrBoardMeetings(
        company_id=payload.company_id,
        meeting_date=payload.meeting_date,
        meeting_type=payload.meeting_type,
        minutes_document_id=payload.minutes_document_id,
        meeting_status=payload.meeting_status,
        created_by_user_id=caller.user_id,
    )
    session.add(meeting)
    await session.commit()
    await session.refresh(meeting)
    return meeting


async def publish_board_document(
    session: AsyncSession, caller: CallerIdentity, payload: BoardDocumentCreate
) -> HrBoardDocuments:
    doc = HrBoardDocuments(
        board_meeting_id=payload.board_meeting_id,
        document_id=payload.document_id,
        title=payload.title,
        sensitivity_class="BOARD",
        published_at=payload.published_at or datetime.now(timezone.utc),
        created_by_user_id=caller.user_id,
    )
    session.add(doc)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="BOARD_DOCUMENT",
        aggregate_id=doc.board_document_id,
        event_type="BoardDocumentPublished",
        payload={"board_document_id": doc.board_document_id, "document_id": doc.document_id},
    )
    await session.commit()
    await session.refresh(doc)
    return doc


async def list_board_documents(session: AsyncSession) -> list[HrBoardDocuments]:
    return list((await session.execute(select(HrBoardDocuments))).scalars().all())
