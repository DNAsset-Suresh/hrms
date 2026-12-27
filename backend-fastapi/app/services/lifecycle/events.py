"""Submodule B2.1 — Lifecycle Policies, Snapshots, Event Creation & Multi-Step Approvals."""

from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import exists, false, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h1_org import HrReportingLines
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h3_talent import HrApprovals
from app.models.h4_lifecycle import HrLifecycleEvents
from app.models.h7_payroll import HrPayrollPeriods
from app.pdp.rls import apply_caller_rls_context
from app.schemas.lifecycle import (
    LifecycleApprovalRequest,
    LifecycleEventCreate,
    LifecycleEventOut,
)

MAX_LEAVER_REVOCATION_SLA_SECONDS = 3600
TWO_STEP_MOVER_EVENTS = frozenset({"TRANSFER", "PROMOTION"})
LOCKED_PAYROLL_PERIOD_STATUSES = ("FINALISED", "LOCKED")


def build_lifecycle_approval_steps(event_type: str) -> list[tuple[int, str]]:
    """Return ordered approval steps by lifecycle event type."""
    if event_type in TWO_STEP_MOVER_EVENTS:
        return [(1, "DEPARTMENT_HEAD"), (2, "HR_ADMIN")]
    return [(1, "HR_ADMIN")]


# @nist ac-3 "Enforce payroll cut-off lock and HR_ADMIN override on back-dated events"
def assert_payroll_lock_allows_effective_date(
    *,
    effective_date: date,
    latest_locked_period_end: date | None,
    hr_override: bool,
    caller_roles: tuple[str, ...] | frozenset[str],
) -> bool:
    """Validate effective_date against locked payroll cut-off; return arrears_required flag."""
    if latest_locked_period_end is None or effective_date > latest_locked_period_end:
        return False

    if not hr_override:
        raise ConflictError(
            "Effective date falls inside a finalised/locked payroll period; HR Admin override is required.",
            code="PAYROLL_LOCK_OVERRIDE_REQUIRED",
        )
    if "HR_ADMIN" not in caller_roles:
        raise ForbiddenError(
            "Only HR_ADMIN can override a back-dated lifecycle event prior to a locked payroll period.",
            code="MISSING_PERMISSION",
        )
    return True


def compute_leaver_sla_status(*, exit_time: datetime, revoked_at: datetime) -> bool:
    """Return True when access revocation finishes within 1 hour of recorded exit_time (HR-FR-021)."""
    return (revoked_at - exit_time).total_seconds() <= MAX_LEAVER_REVOCATION_SLA_SECONDS


def build_mover_access_delta(
    from_values: dict[str, Any], to_values: dict[str, Any]
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    """Compute MOVER roles/scope delta when branch, department, designation, or roles change."""
    roles_add = list(to_values.get("roles_to_add") or [])
    roles_remove = list(to_values.get("roles_to_remove") or [])

    branch_changed = to_values.get("branch_id") is not None and to_values.get("branch_id") != from_values.get("branch_id")
    designation_changed = to_values.get("designation_id") is not None and to_values.get("designation_id") != from_values.get("designation_id")
    department_changed = to_values.get("department_id") is not None and to_values.get("department_id") != from_values.get("department_id")
    # A branch move ends the old department even when no new one is named.
    department_changed = department_changed or (branch_changed and from_values.get("department_id") is not None)

    if not (roles_add or roles_remove or branch_changed or designation_changed or department_changed):
        return None, None

    add_payload = {
        "roles": roles_add,
        "branch_id": to_values.get("branch_id"),
        "department_id": to_values.get("department_id"),
        "designation_id": to_values.get("designation_id"),
    }
    remove_payload = {
        "roles": roles_remove,
        "branch_id": from_values.get("branch_id") if branch_changed else None,
        "department_id": from_values.get("department_id") if department_changed else None,
        "designation_id": from_values.get("designation_id") if designation_changed else None,
    }
    return add_payload, remove_payload


def to_lifecycle_event_out(
    event: HrLifecycleEvents,
    *,
    arrears_required: bool | None = None,
    provisioning_request_id: UUID | None = None,
) -> LifecycleEventOut:
    """Map an ORM lifecycle event to its public response DTO."""
    arrears = (
        arrears_required
        if arrears_required is not None
        else bool(isinstance(event.from_values, dict) and event.from_values.get("arrears_required"))
    )
    return LifecycleEventOut(
        lifecycle_event_id=event.lifecycle_event_id,
        employee_id=event.employee_id,
        event_type=event.event_type,
        effective_date=event.effective_date,
        from_values=event.from_values,
        to_values=event.to_values,
        reason=event.reason,
        event_status=event.event_status,
        applied_at=event.applied_at,
        arrears_required=arrears,
        provisioning_request_id=provisioning_request_id,
    )


async def load_employee_in_company(session: AsyncSession, employee_id: UUID, company_id: UUID) -> HrEmployees:
    """Fetch employee verifying company scope or raise 404 NotFoundError."""
    emp = (
        await session.execute(
            select(HrEmployees).where(
                HrEmployees.employee_id == employee_id,
                HrEmployees.company_id == company_id,
            )
        )
    ).scalar_one_or_none()
    if emp is None:
        raise NotFoundError("Employee")
    return emp


async def load_event_in_company(
    session: AsyncSession,
    lifecycle_event_id: UUID,
    company_id: UUID,
    *,
    for_update: bool = False,
) -> HrLifecycleEvents:
    """Fetch a lifecycle event verifying company scope, optionally locking the row."""
    stmt = select(HrLifecycleEvents).where(HrLifecycleEvents.lifecycle_event_id == lifecycle_event_id)
    if for_update:
        stmt = stmt.with_for_update()
    event = (await session.execute(stmt)).scalar_one_or_none()
    if event is None:
        raise NotFoundError("Lifecycle event")
    await load_employee_in_company(session, event.employee_id, company_id)
    return event


async def _get_latest_locked_period_end(session: AsyncSession, company_id: UUID) -> date | None:
    return (
        await session.execute(
            select(HrPayrollPeriods.period_end)
            .where(
                HrPayrollPeriods.company_id == company_id,
                HrPayrollPeriods.period_status.in_(LOCKED_PAYROLL_PERIOD_STATUSES),
            )
            .order_by(HrPayrollPeriods.period_end.desc())
            .limit(1)
        )
    ).scalar_one_or_none()


async def snapshot_current_assignment_and_manager(
    session: AsyncSession, employee_id: UUID
) -> tuple[HrEmployeeAssignments | None, HrReportingLines | None, dict[str, Any]]:
    """Capture active primary assignment, solid manager line, and serialized snapshot."""
    assignment = (
        await session.execute(
            select(HrEmployeeAssignments)
            .where(
                HrEmployeeAssignments.employee_id == employee_id,
                HrEmployeeAssignments.is_primary.is_(True),
                HrEmployeeAssignments.valid_until.is_(None),
            )
            .limit(1)
        )
    ).scalar_one_or_none()

    solid_line = (
        await session.execute(
            select(HrReportingLines)
            .where(
                HrReportingLines.employee_id == employee_id,
                HrReportingLines.line_type == "SOLID",
                HrReportingLines.valid_until.is_(None),
            )
            .limit(1)
        )
    ).scalar_one_or_none()

    snapshot: dict[str, Any] = {
        "branch_id": str(assignment.branch_id) if assignment else None,
        "department_id": str(assignment.department_id) if assignment and assignment.department_id else None,
        "team_id": str(assignment.team_id) if assignment and assignment.team_id else None,
        "designation_id": str(assignment.designation_id) if assignment else None,
        "position_id": str(assignment.position_id) if assignment and assignment.position_id else None,
        "grade_id": str(assignment.grade_id) if assignment and assignment.grade_id else None,
        "manager_employee_id": str(solid_line.manager_employee_id) if solid_line else None,
    }
    return assignment, solid_line, snapshot


async def create_lifecycle_event(
    session: AsyncSession, caller: CallerIdentity, payload: LifecycleEventCreate
) -> LifecycleEventOut:
    """Create a pending effective-dated mover lifecycle event with SoD approvals."""
    await apply_caller_rls_context(session, caller)
    emp = await load_employee_in_company(session, payload.employee_id, caller.company_id)
    if emp.employee_status == "SEPARATED":
        raise ConflictError("Cannot create lifecycle event for a SEPARATED employee.")
    if payload.to_values.manager_employee_id == payload.employee_id:
        raise ValidationAppError("Employee cannot be set as their own reporting manager.")

    locked_end = await _get_latest_locked_period_end(session, caller.company_id)
    arrears = assert_payroll_lock_allows_effective_date(
        effective_date=payload.effective_date,
        latest_locked_period_end=locked_end,
        hr_override=payload.hr_override,
        caller_roles=caller.roles,
    )

    _, _, from_snapshot = await snapshot_current_assignment_and_manager(session, payload.employee_id)
    from_snapshot["hr_override"] = payload.hr_override
    from_snapshot["arrears_required"] = arrears

    event = HrLifecycleEvents(
        employee_id=payload.employee_id,
        event_type=payload.event_type,
        effective_date=payload.effective_date,
        from_values=from_snapshot,
        to_values=payload.to_values.model_dump(mode="json", exclude_none=True),
        reason=payload.reason,
        event_status="PENDING_APPROVAL",
        created_by_user_id=caller.user_id,
    )
    session.add(event)
    await session.flush()

    for step_no, role_code in build_lifecycle_approval_steps(payload.event_type):
        session.add(
            HrApprovals(
                subject_type="LIFECYCLE_EVENT",
                subject_id=event.lifecycle_event_id,
                step_no=step_no,
                approver_role_code=role_code,
                decision="PENDING",
                created_by_user_id=caller.user_id,
            )
        )
    await session.commit()
    await session.refresh(event)
    return to_lifecycle_event_out(event, arrears_required=arrears)


async def _load_and_authorize_step(
    session: AsyncSession,
    caller: CallerIdentity,
    event: HrLifecycleEvents,
    step_no: int,
) -> HrApprovals:
    if event.created_by_user_id == caller.user_id:
        raise ForbiddenError(
            "Segregation of duties: creator cannot approve own lifecycle event.",
            code="SOD_VIOLATION",
        )
    step = (
        await session.execute(
            select(HrApprovals)
            .where(
                HrApprovals.subject_type == "LIFECYCLE_EVENT",
                HrApprovals.subject_id == event.lifecycle_event_id,
                HrApprovals.step_no == step_no,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if step is None:
        raise NotFoundError("Approval step")
    if step.decision != "PENDING":
        raise ConflictError("Approval step has already been decided.")
    if step.approver_role_code not in caller.roles:
        raise ForbiddenError(f"Step {step_no} requires role {step.approver_role_code}.")
    if step.approver_role_code == "DEPARTMENT_HEAD" and caller.department_subtree_ids:
        current_asgn, _, _ = await snapshot_current_assignment_and_manager(session, event.employee_id)
        if current_asgn is None or current_asgn.department_id not in caller.department_subtree_ids:
            raise ForbiddenError("Target employee is outside department head ABAC subtree scope.", code="OUT_OF_SCOPE")

    prior_unapproved = (
        await session.execute(
            select(HrApprovals.approval_id).where(
                HrApprovals.subject_type == "LIFECYCLE_EVENT",
                HrApprovals.subject_id == event.lifecycle_event_id,
                HrApprovals.step_no < step_no,
                HrApprovals.decision != "APPROVED",
            )
        )
    ).scalar_one_or_none()
    if prior_unapproved is not None:
        raise ConflictError("Previous approval steps must be approved first.")
    return step


# @nist ac-3 "Enforce SoD & department ABAC scope on lifecycle event approval"
async def decide_lifecycle_step(
    session: AsyncSession,
    caller: CallerIdentity,
    lifecycle_event_id: UUID,
    step_no: int,
    payload: LifecycleApprovalRequest,
) -> LifecycleEventOut:
    """Decide one approval step for a lifecycle event with strict SoD."""
    await apply_caller_rls_context(session, caller)
    event = await load_event_in_company(
        session, lifecycle_event_id, caller.company_id, for_update=True
    )
    if event.event_status != "PENDING_APPROVAL":
        raise ConflictError("Only PENDING_APPROVAL lifecycle events can be decided.")

    step = await _load_and_authorize_step(session, caller, event, step_no)
    step.decision = payload.decision
    step.reason = payload.reason
    step.approver_user_id = caller.user_id
    step.decided_at = datetime.now(UTC)
    await session.flush()

    if payload.decision == "REJECTED":
        event.event_status = "CANCELLED"
    else:
        remaining = (
            await session.execute(
                select(HrApprovals.approval_id).where(
                    HrApprovals.subject_type == "LIFECYCLE_EVENT",
                    HrApprovals.subject_id == lifecycle_event_id,
                    HrApprovals.decision == "PENDING",
                )
            )
        ).scalar_one_or_none()
        if remaining is None:
            event.event_status = "APPROVED"

    await session.commit()
    await session.refresh(event)
    return to_lifecycle_event_out(event)


# @nist ac-3 "Enforce fail-closed branch and department ABAC on lifecycle queries"
def apply_lifecycle_employee_abac(stmt: Any, caller: CallerIdentity) -> Any:
    """Restrict employee-backed lifecycle rows by caller company/branch/department ABAC."""
    roles = set(caller.roles)
    if roles & {"HR_ADMIN", "COO", "CEO", "OVERALL_ADMIN"}:
        return stmt
    if roles & {"DEPARTMENT_HEAD", "DEPARTMENT_MANAGER", "BRANCH_DEPT_MANAGER"}:
        clause = (
            HrEmployeeAssignments.department_id.in_(caller.department_subtree_ids)
            if caller.department_subtree_ids
            else false()
        )
    elif roles & {"TEAM_LEAD", "BRANCH_TEAM_LEAD"}:
        clause = HrEmployeeAssignments.team_id.in_(caller.team_ids) if caller.team_ids else false()
    elif roles & {"BRANCH_MANAGER", "BRANCH_SUPERVISOR", "ASSOCIATE_FINANCE_OFFICER", "ASSOCIATE_LEGAL_OFFICER"}:
        clause = HrEmployeeAssignments.branch_id.in_(caller.assigned_branch_ids) if caller.assigned_branch_ids else false()
    elif caller.employee_id is not None:
        return stmt.where(HrEmployees.employee_id == caller.employee_id)
    else:
        return stmt.where(false())

    return stmt.where(
        exists(
            select(HrEmployeeAssignments.assignment_id).where(
                HrEmployeeAssignments.employee_id == HrEmployees.employee_id,
                HrEmployeeAssignments.is_primary.is_(True),
                HrEmployeeAssignments.valid_until.is_(None),
                clause,
            )
        )
    )


async def list_lifecycle_events(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    employee_id: UUID | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[LifecycleEventOut]:
    """List lifecycle events within the caller's company and fail-closed ABAC scope."""
    await apply_caller_rls_context(session, caller)
    stmt = (
        select(HrLifecycleEvents)
        .join(HrEmployees, HrEmployees.employee_id == HrLifecycleEvents.employee_id)
        .where(HrEmployees.company_id == caller.company_id)
        .order_by(HrLifecycleEvents.effective_date.desc(), HrLifecycleEvents.created_at.desc())
    )
    if employee_id is not None:
        stmt = stmt.where(HrLifecycleEvents.employee_id == employee_id)

    stmt = apply_lifecycle_employee_abac(stmt, caller)
    rows = (await session.execute(stmt.limit(limit).offset(offset))).scalars().all()
    return [to_lifecycle_event_out(row) for row in rows]
