"""Submodule B4.1 — Employee master, primary/secondary assignments & PDP enforcement (Module H2)."""

from __future__ import annotations

from datetime import timedelta
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.crypto import encrypt_field
from app.core.errors import ForbiddenError, NotFoundError, ValidationAppError
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.pdp.catalogue import ROLE_POLICIES, SensitivityClass
from app.pdp.engine import (
    ResourceContext,
    evaluate_policy,
    record_policy_decision,
    resolve_effective_role_policy,
)
from app.pdp.rls import apply_caller_rls_context
from app.schemas.employees import AssignmentCreate, EmployeeCreate, EmployeeOptionOut, EmployeeOut
from app.services.employee.validators import assert_unique_employee_identity, escape_like_pattern
from app.services.organisation.departments import assert_unit_accepts_people
from app.services.organisation.designations import assert_designation_assignable
from app.services.organisation.seats import claim_seat, seat_claim, sync_seats
from app.services.organisation.shared_offices import load_branch_in_company
from app.services.outbox import enqueue_outbox_event


# @nist ac-3 "Enforce tenant company_id isolation on employee lookups"
async def load_employee_and_primary_assignment(
    session: AsyncSession,
    employee_id: UUID,
    *,
    company_id: UUID | None = None,
    for_update: bool = False,
) -> tuple[HrEmployees, HrEmployeeAssignments | None]:
    """Load an employee and active primary assignment within optional company scope."""
    stmt = select(HrEmployees).where(HrEmployees.employee_id == employee_id)
    if company_id is not None:
        stmt = stmt.where(HrEmployees.company_id == company_id)
    if for_update:
        stmt = stmt.with_for_update()

    emp = (await session.execute(stmt)).scalar_one_or_none()
    if emp is None:
        raise NotFoundError("Employee")

    assign_stmt = select(HrEmployeeAssignments).where(
        HrEmployeeAssignments.employee_id == employee_id,
        HrEmployeeAssignments.is_primary.is_(True),
        HrEmployeeAssignments.valid_until.is_(None),
    )
    if for_update:
        assign_stmt = assign_stmt.with_for_update()
    assignment = (await session.execute(assign_stmt)).scalar_one_or_none()
    return emp, assignment


# @nist ac-3 "Record every PDP decision and apply PostgreSQL RLS on ALLOW"
# @nist au-2 "Audit employee record access decisions before raising 403"
async def enforce_employee_access(
    session: AsyncSession,
    *,
    caller: CallerIdentity,
    emp: HrEmployees,
    assignment: HrEmployeeAssignments | None,
    action: str,
    sensitivity_class: SensitivityClass,
    resource_type: str,
    resource_id: UUID | None = None,
    purpose: str | None = None,
) -> UUID:
    """Evaluate PDP + record audit decision + bind PostgreSQL RLS for employee resources."""
    res = ResourceContext(
        resource_type=resource_type,
        company_id=emp.company_id,
        sensitivity_class=sensitivity_class,
        resource_id=resource_id or emp.employee_id,
        branch_id=assignment.branch_id if assignment else None,
        department_id=assignment.department_id if assignment else None,
        team_id=assignment.team_id if assignment else None,
        owner_employee_id=emp.employee_id,
    )
    decision = evaluate_policy(caller, res, action, channel="API", purpose=purpose)
    await record_policy_decision(
        session,
        caller=caller,
        resource=res,
        action=action,
        channel="API",
        purpose=purpose,
        result=decision,
    )
    if decision.decision != "ALLOW":
        await session.commit()
        raise ForbiddenError(decision.detail, code=decision.reason_code)
    await apply_caller_rls_context(session, caller)
    return decision.decision_id


def to_employee_out(emp: HrEmployees, assignment: HrEmployeeAssignments | None) -> EmployeeOut:
    """Map employee master and active primary assignment ORM models to API DTO."""
    return EmployeeOut(
        employee_id=emp.employee_id,
        company_id=emp.company_id,
        employee_number=emp.employee_number,
        user_id=emp.user_id,
        first_name=emp.first_name,
        last_name=emp.last_name,
        preferred_name=emp.preferred_name,
        gender=emp.gender,
        work_email=emp.work_email,
        employment_type=emp.employment_type,
        joining_date=emp.joining_date,
        probation_end_date=emp.probation_end_date,
        confirmation_date=emp.confirmation_date,
        employee_status=emp.employee_status,
        separation_date=emp.separation_date,
        sensitivity_class=emp.sensitivity_class,
        branch_id=assignment.branch_id if assignment else None,
        department_id=assignment.department_id if assignment else None,
        designation_id=assignment.designation_id if assignment else None,
    )


def _build_employee_model(
    caller: CallerIdentity, payload: EmployeeCreate, normalized_emp_no: str
) -> HrEmployees:
    dob_encrypted = encrypt_field(payload.date_of_birth.isoformat()) if payload.date_of_birth else None
    return HrEmployees(
        company_id=payload.company_id,
        employee_number=normalized_emp_no,
        user_id=payload.user_id,
        first_name=payload.first_name,
        last_name=payload.last_name,
        preferred_name=payload.preferred_name,
        date_of_birth_encrypted=dob_encrypted,
        gender=payload.gender,
        work_email=str(payload.work_email).lower() if payload.work_email else None,
        employment_type=payload.employment_type,
        joining_date=payload.joining_date,
        probation_end_date=payload.probation_end_date,
        employee_status=payload.employee_status,
        sensitivity_class="CONFIDENTIAL",
        created_by_user_id=caller.user_id,
    )


async def _assert_assignment_refs_in_company(
    session: AsyncSession,
    company_id: UUID,
    payload: EmployeeCreate | AssignmentCreate,
    *,
    employee_id: UUID | None = None,
) -> None:
    await load_branch_in_company(session, payload.branch_id, company_id, require_active=True)
    await assert_unit_accepts_people(
        session, branch_id=payload.branch_id, department_id=payload.department_id, team_id=payload.team_id
    )
    await assert_designation_assignable(
        session, company_id, payload.designation_id, held_by_employee_id=employee_id
    )


# @nist sc-13 "Encrypt date of birth at rest before persistence"
async def create_employee(
    session: AsyncSession, caller: CallerIdentity, payload: EmployeeCreate
) -> EmployeeOut:
    """Create employee master + initial primary assignment and emit EmployeeJoined."""
    if payload.company_id != caller.company_id:
        raise ForbiddenError("Cannot create an employee in another company.")

    normalized_emp_no = payload.employee_number.strip().upper()
    await _assert_assignment_refs_in_company(session, payload.company_id, payload)
    await assert_unique_employee_identity(
        session,
        company_id=payload.company_id,
        employee_number=normalized_emp_no,
        user_id=payload.user_id,
    )
    emp = _build_employee_model(caller, payload, normalized_emp_no)
    session.add(emp)
    await session.flush()
    claim = seat_claim(payload, caller.company_id, emp.employee_id, payload.joining_date)
    department_id, team_id = await claim_seat(session, claim)
    assignment = HrEmployeeAssignments(
        employee_id=emp.employee_id,
        branch_id=payload.branch_id,
        department_id=department_id,
        team_id=team_id,
        designation_id=payload.designation_id,
        position_id=payload.position_id,
        grade_id=payload.grade_id,
        is_primary=True,
        valid_from=payload.joining_date,
        created_by_user_id=caller.user_id,
    )
    session.add(assignment)
    await sync_seats(session, [payload.position_id])
    enqueue_outbox_event(
        session,
        aggregate_type="EMPLOYEE",
        aggregate_id=emp.employee_id,
        event_type="EmployeeJoined",
        payload={
            "employee_id": emp.employee_id,
            "company_id": emp.company_id,
            "branch_id": payload.branch_id,
            "designation_id": payload.designation_id,
            "employment_type": emp.employment_type,
            "employee_status": emp.employee_status,
        },
    )
    await session.commit()
    return to_employee_out(emp, assignment)


async def get_employee_profile(
    session: AsyncSession, caller: CallerIdentity, employee_id: UUID
) -> EmployeeOut:
    """Retrieve a company-scoped employee profile after PDP authorization."""
    await apply_caller_rls_context(session, caller)
    emp, assignment = await load_employee_and_primary_assignment(
        session, employee_id, company_id=caller.company_id
    )
    action = "self.view" if caller.employee_id == employee_id else "employee.view"
    await enforce_employee_access(
        session,
        caller=caller,
        emp=emp,
        assignment=assignment,
        action=action,
        sensitivity_class="CONFIDENTIAL",
        resource_type="EMPLOYEE",
    )
    await session.commit()
    return to_employee_out(emp, assignment)


async def create_assignment(
    session: AsyncSession, caller: CallerIdentity, employee_id: UUID, payload: AssignmentCreate
) -> HrEmployeeAssignments:
    """Add an effective-dated assignment, locking and closing prior primary when replaced."""
    emp, current_primary = await load_employee_and_primary_assignment(
        session, employee_id, company_id=caller.company_id, for_update=True
    )
    await _assert_assignment_refs_in_company(session, caller.company_id, payload, employee_id=employee_id)
    replaced = current_primary if payload.is_primary else None
    if replaced is not None and payload.valid_from < replaced.valid_from:
        raise ValidationAppError("New primary assignment valid_from cannot precede current assignment.")
    department_id, team_id = await claim_seat(
        session,
        seat_claim(payload, caller.company_id, emp.employee_id, payload.valid_from, replaced),
    )
    if replaced is not None:
        # valid_until is the last day worked, so it is the day before the new one starts.
        replaced.valid_until = max(payload.valid_from - timedelta(days=1), replaced.valid_from)

    assignment = HrEmployeeAssignments(
        employee_id=emp.employee_id,
        branch_id=payload.branch_id,
        department_id=department_id,
        team_id=team_id,
        designation_id=payload.designation_id,
        position_id=payload.position_id,
        grade_id=payload.grade_id,
        is_primary=payload.is_primary,
        valid_from=payload.valid_from,
        created_by_user_id=caller.user_id,
    )
    session.add(assignment)
    await session.flush()
    await sync_seats(session, [payload.position_id, replaced.position_id if replaced else None])
    enqueue_outbox_event(
        session,
        aggregate_type="EMPLOYEE",
        aggregate_id=emp.employee_id,
        event_type="EmployeeAssignmentChanged",
        payload={
            "employee_id": emp.employee_id,
            "branch_id": payload.branch_id,
            "department_id": payload.department_id,
            "designation_id": payload.designation_id,
            "valid_from": payload.valid_from.isoformat(),
        },
    )
    await session.commit()
    await session.refresh(assignment)
    return assignment


def _apply_employee_scope_filters(stmt: Any, caller: CallerIdentity, view: str) -> Any:
    roles = set(caller.roles)
    if roles & {"HR_ADMIN", "COO", "CEO", "CFO", "FINANCIAL_ADMIN", "LEGAL_ADMIN"}:
        return stmt
    if roles & {"DEPARTMENT_HEAD", "DEPARTMENT_MANAGER", "BRANCH_DEPT_MANAGER"}:
        return stmt.where(
            HrEmployeeAssignments.department_id.in_(caller.department_subtree_ids)
            if caller.department_subtree_ids
            else False
        )
    if roles & {"TEAM_LEAD", "BRANCH_SUPERVISOR", "BRANCH_TEAM_LEAD"}:
        return stmt.where(
            HrEmployeeAssignments.team_id.in_(caller.team_ids) if caller.team_ids else False
        )
    if roles & {"BRANCH_MANAGER", "ASSOCIATE_FINANCE_OFFICER", "ASSOCIATE_LEGAL_OFFICER"}:
        return stmt.where(
            HrEmployeeAssignments.branch_id.in_(caller.assigned_branch_ids)
            if caller.assigned_branch_ids
            else False
        )
    if view == "full" and caller.employee_id is not None:
        return stmt.where(HrEmployees.employee_id == caller.employee_id)
    return stmt


def _assert_full_directory_permitted(caller: CallerIdentity) -> None:
    if not caller.is_active:
        raise ForbiddenError("Account is inactive or separated.", code="MISSING_PERMISSION")
    if "class:CONFIDENTIAL" in caller.explicit_denies or "CONFIDENTIAL" in caller.explicit_denies:
        raise ForbiddenError("Full directory view blocked by explicit deny.", code="EXPLICIT_DENY")
    overrides = {ov.role_code: ov for ov in caller.role_mapping_overrides}
    effective = [
        resolve_effective_role_policy(ROLE_POLICIES[r], overrides) for r in caller.roles if r in ROLE_POLICIES
    ]
    allowed = any("CONFIDENTIAL" in pol.allowed_classes for pol in effective)
    if not allowed:
        raise ForbiddenError(
            "Full directory view requires CONFIDENTIAL access; use view=options.",
            code="RESTRICTED_CLASS",
        )


def _format_employee_rows(
    rows: list[Any], view: Literal["full", "options"]
) -> list[EmployeeOut] | list[EmployeeOptionOut]:
    if view == "options":
        return [
            EmployeeOptionOut(
                employee_id=e.employee_id,
                employee_number=e.employee_number,
                display_name=f"{e.first_name} {e.last_name or ''}".strip(),
                branch_id=a.branch_id if a else None,
                designation_id=a.designation_id if a else None,
                employee_status=e.employee_status,
            )
            for e, a in rows
        ]
    return [to_employee_out(e, a) for e, a in rows]


async def list_employees(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    search: str | None = None,
    branch_id: UUID | None = None,
    employee_status: str | None = None,
    view: Literal["full", "options"] = "full",
    limit: int = 100,
    offset: int = 0,
) -> list[EmployeeOut] | list[EmployeeOptionOut]:
    """List company employees scoped by caller ABAC & PG RLS in full or dropdown options view."""
    if view == "full":
        _assert_full_directory_permitted(caller)
    await apply_caller_rls_context(session, caller)
    stmt = (
        select(HrEmployees, HrEmployeeAssignments)
        .outerjoin(
            HrEmployeeAssignments,
            (HrEmployeeAssignments.employee_id == HrEmployees.employee_id)
            & (HrEmployeeAssignments.is_primary.is_(True))
            & (HrEmployeeAssignments.valid_until.is_(None)),
        )
        .where(HrEmployees.company_id == caller.company_id)
        .order_by(HrEmployees.employee_number.asc())
    )
    stmt = _apply_employee_scope_filters(stmt, caller, view)
    if branch_id is not None:
        stmt = stmt.where(HrEmployeeAssignments.branch_id == branch_id)
    if employee_status is not None:
        stmt = stmt.where(HrEmployees.employee_status == employee_status.upper())
    if search and search.strip():
        pattern = f"%{escape_like_pattern(search.strip().lower())}%"
        stmt = stmt.where(
            or_(
                func.lower(HrEmployees.employee_number).like(pattern, escape="\\"),
                func.lower(HrEmployees.first_name).like(pattern, escape="\\"),
                func.lower(func.coalesce(HrEmployees.last_name, "")).like(pattern, escape="\\"),
                func.lower(func.coalesce(HrEmployees.work_email, "")).like(pattern, escape="\\"),
            )
        )
    rows = list((await session.execute(stmt.limit(limit).offset(offset))).all())
    return _format_employee_rows(rows, view)


async def list_employee_assignments(
    session: AsyncSession,
    caller: CallerIdentity,
    employee_id: UUID,
    *,
    limit: int = 50,
    offset: int = 0,
) -> list[HrEmployeeAssignments]:
    """List effective-dated assignments for a company-scoped employee."""
    await apply_caller_rls_context(session, caller)
    emp, assignment = await load_employee_and_primary_assignment(
        session, employee_id, company_id=caller.company_id
    )
    action = "self.view" if caller.employee_id == employee_id else "employee.view"
    await enforce_employee_access(
        session,
        caller=caller,
        emp=emp,
        assignment=assignment,
        action=action,
        sensitivity_class="CONFIDENTIAL",
        resource_type="EMPLOYEE_ASSIGNMENT",
    )
    stmt = (
        select(HrEmployeeAssignments)
        .where(HrEmployeeAssignments.employee_id == employee_id)
        .order_by(HrEmployeeAssignments.valid_from.desc())
        .limit(limit)
        .offset(offset)
    )
    rows = list((await session.execute(stmt)).scalars().all())
    await session.commit()
    return rows
