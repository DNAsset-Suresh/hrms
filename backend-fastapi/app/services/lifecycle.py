"""Module H4 — Lifecycle Movers, Offboarding & <=1h Leaver Automation Services."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h1_org import HrReportingLines
from app.models.h12_district import HrAccessGrants
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h3_talent import HrApprovals, HrChecklistItems, HrChecklists
from app.models.h4_lifecycle import (
    HrAccessProvisioningRequests,
    HrLifecycleEvents,
    HrSeparations,
)
from app.models.h7_payroll import HrPayrollPeriods
from app.schemas.lifecycle import (
    FnfStatusUpdateRequest,
    LeaverExecuteRequest,
    LifecycleApprovalRequest,
    LifecycleEventCreate,
    LifecycleEventOut,
    SeparationInitiateRequest,
    SeparationOut,
)
from app.services.onboarding import instantiate_checklist_from_template
from app.services.outbox import enqueue_outbox_event

MAX_LEAVER_REVOCATION_SLA_SECONDS = 3600
TWO_STEP_MOVER_EVENTS = frozenset({"TRANSFER", "PROMOTION"})
LOCKED_PAYROLL_PERIOD_STATUSES = ("FINALISED", "LOCKED")


def build_lifecycle_approval_steps(event_type: str) -> list[tuple[int, str]]:
    """Return ordered approval steps by lifecycle event type."""
    if event_type in TWO_STEP_MOVER_EVENTS:
        return [(1, "DEPARTMENT_HEAD"), (2, "HR_ADMIN")]
    return [(1, "HR_ADMIN")]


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
    elapsed_seconds = (revoked_at - exit_time).total_seconds()
    return elapsed_seconds <= MAX_LEAVER_REVOCATION_SLA_SECONDS


def build_mover_access_delta(
    from_values: dict, to_values: dict
) -> tuple[dict | None, dict | None]:
    """Compute MOVER roles/scope delta when branch, department, designation, or roles change."""
    roles_add = list(to_values.get("roles_to_add") or [])
    roles_remove = list(to_values.get("roles_to_remove") or [])

    branch_changed = (
        to_values.get("branch_id") is not None
        and to_values.get("branch_id") != from_values.get("branch_id")
    )
    designation_changed = (
        to_values.get("designation_id") is not None
        and to_values.get("designation_id") != from_values.get("designation_id")
    )
    department_changed = (
        to_values.get("department_id") is not None
        and to_values.get("department_id") != from_values.get("department_id")
    )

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


async def _load_employee_in_company(
    session: AsyncSession, employee_id: UUID, company_id: UUID
) -> HrEmployees:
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


async def _get_latest_locked_period_end(
    session: AsyncSession, company_id: UUID
) -> date | None:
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


async def _snapshot_current_assignment_and_manager(
    session: AsyncSession, employee_id: UUID
) -> tuple[HrEmployeeAssignments | None, HrReportingLines | None, dict]:
    current_assignment = (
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

    current_solid_line = (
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

    snapshot: dict[str, str | None] = {
        "branch_id": str(current_assignment.branch_id) if current_assignment else None,
        "department_id": (
            str(current_assignment.department_id)
            if current_assignment and current_assignment.department_id
            else None
        ),
        "team_id": (
            str(current_assignment.team_id)
            if current_assignment and current_assignment.team_id
            else None
        ),
        "designation_id": str(current_assignment.designation_id) if current_assignment else None,
        "position_id": (
            str(current_assignment.position_id)
            if current_assignment and current_assignment.position_id
            else None
        ),
        "grade_id": (
            str(current_assignment.grade_id)
            if current_assignment and current_assignment.grade_id
            else None
        ),
        "manager_employee_id": (
            str(current_solid_line.manager_employee_id) if current_solid_line else None
        ),
    }
    return current_assignment, current_solid_line, snapshot


async def create_lifecycle_event(
    session: AsyncSession,
    caller: CallerIdentity,
    payload: LifecycleEventCreate,
) -> LifecycleEventOut:
    """Create a pending effective-dated mover lifecycle event with SoD approvals."""
    emp = await _load_employee_in_company(session, payload.employee_id, caller.company_id)
    if emp.employee_status == "SEPARATED":
        raise ConflictError("Cannot create lifecycle event for a SEPARATED employee.")
    if payload.to_values.manager_employee_id == payload.employee_id:
        raise ValidationAppError("Employee cannot be set as their own reporting manager.")

    locked_end = await _get_latest_locked_period_end(session, caller.company_id)
    arrears_required = assert_payroll_lock_allows_effective_date(
        effective_date=payload.effective_date,
        latest_locked_period_end=locked_end,
        hr_override=payload.hr_override,
        caller_roles=caller.roles,
    )

    _, _, from_snapshot = await _snapshot_current_assignment_and_manager(
        session, payload.employee_id
    )
    from_snapshot["hr_override"] = payload.hr_override
    from_snapshot["arrears_required"] = arrears_required

    to_payload = payload.to_values.model_dump(mode="json", exclude_none=True)
    event = HrLifecycleEvents(
        employee_id=payload.employee_id,
        event_type=payload.event_type,
        effective_date=payload.effective_date,
        from_values=from_snapshot,
        to_values=to_payload,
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
        arrears_required=arrears_required,
    )


async def decide_lifecycle_step(
    session: AsyncSession,
    caller: CallerIdentity,
    lifecycle_event_id: UUID,
    step_no: int,
    payload: LifecycleApprovalRequest,
) -> LifecycleEventOut:
    """Decide one approval step for a lifecycle event with strict SoD."""
    event = (
        await session.execute(
            select(HrLifecycleEvents).where(
                HrLifecycleEvents.lifecycle_event_id == lifecycle_event_id
            )
        )
    ).scalar_one_or_none()
    if event is None:
        raise NotFoundError("Lifecycle event")
    await _load_employee_in_company(session, event.employee_id, caller.company_id)

    if event.created_by_user_id == caller.user_id:
        raise ForbiddenError(
            "Segregation of duties: creator cannot approve own lifecycle event.",
            code="SOD_VIOLATION",
        )

    step = (
        await session.execute(
            select(HrApprovals).where(
                HrApprovals.subject_type == "LIFECYCLE_EVENT",
                HrApprovals.subject_id == lifecycle_event_id,
                HrApprovals.step_no == step_no,
            )
        )
    ).scalar_one_or_none()
    if step is None:
        raise NotFoundError("Approval step")
    if step.decision != "PENDING":
        raise ConflictError("Approval step has already been decided.")
    if step.approver_role_code not in caller.roles:
        raise ForbiddenError(f"Step {step_no} requires role {step.approver_role_code}.")
    if step.approver_role_code == "DEPARTMENT_HEAD" and caller.department_subtree_ids:
        current_assignment, _, _ = await _snapshot_current_assignment_and_manager(
            session, event.employee_id
        )
        if (
            current_assignment is None
            or current_assignment.department_id not in caller.department_subtree_ids
        ):
            raise ForbiddenError(
                "Target employee is outside department head ABAC subtree scope.",
                code="OUT_OF_SCOPE",
            )

    prior_unapproved = (
        await session.execute(
            select(HrApprovals.approval_id).where(
                HrApprovals.subject_type == "LIFECYCLE_EVENT",
                HrApprovals.subject_id == lifecycle_event_id,
                HrApprovals.step_no < step_no,
                HrApprovals.decision != "APPROVED",
            )
        )
    ).scalar_one_or_none()
    if prior_unapproved is not None:
        raise ConflictError("Previous approval steps must be approved first.")

    step.decision = payload.decision
    step.reason = payload.reason
    step.approver_user_id = caller.user_id
    step.decided_at = datetime.now(timezone.utc)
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
    arrears_required = bool(
        isinstance(event.from_values, dict) and event.from_values.get("arrears_required")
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
        arrears_required=arrears_required,
    )


async def _apply_assignment_change(
    session: AsyncSession,
    *,
    caller_user_id: UUID,
    event: HrLifecycleEvents,
    current_assignment: HrEmployeeAssignments | None,
    to_values: dict,
) -> bool:
    assignment_keys = {
        "branch_id",
        "department_id",
        "team_id",
        "designation_id",
        "position_id",
        "grade_id",
    }
    if not (assignment_keys & set(to_values.keys())):
        return False

    close_date = event.effective_date - timedelta(days=1)
    if current_assignment is not None:
        current_assignment.valid_until = (
            close_date if close_date >= current_assignment.valid_from else event.effective_date
        )

    new_branch = (
        UUID(to_values["branch_id"])
        if to_values.get("branch_id")
        else (current_assignment.branch_id if current_assignment else None)
    )
    new_designation = (
        UUID(to_values["designation_id"])
        if to_values.get("designation_id")
        else (current_assignment.designation_id if current_assignment else None)
    )
    if new_branch is None or new_designation is None:
        raise ValidationAppError("Lifecycle assignment change requires branch_id and designation_id.")

    session.add(
        HrEmployeeAssignments(
            employee_id=event.employee_id,
            branch_id=new_branch,
            department_id=(
                UUID(to_values["department_id"])
                if "department_id" in to_values and to_values["department_id"]
                else (current_assignment.department_id if current_assignment else None)
            ),
            team_id=(
                UUID(to_values["team_id"])
                if "team_id" in to_values and to_values["team_id"]
                else (current_assignment.team_id if current_assignment else None)
            ),
            designation_id=new_designation,
            position_id=(
                UUID(to_values["position_id"])
                if "position_id" in to_values and to_values["position_id"]
                else (current_assignment.position_id if current_assignment else None)
            ),
            grade_id=(
                UUID(to_values["grade_id"])
                if "grade_id" in to_values and to_values["grade_id"]
                else (current_assignment.grade_id if current_assignment else None)
            ),
            is_primary=True,
            valid_from=event.effective_date,
            lifecycle_event_id=event.lifecycle_event_id,
            created_by_user_id=caller_user_id,
        )
    )
    return True


async def _apply_solid_manager_change(
    session: AsyncSession,
    *,
    caller_user_id: UUID,
    event: HrLifecycleEvents,
    current_solid_line: HrReportingLines | None,
    to_values: dict,
) -> bool:
    raw_mgr = to_values.get("manager_employee_id")
    if not raw_mgr:
        return False

    new_manager_id = UUID(raw_mgr)
    if new_manager_id == event.employee_id:
        raise ValidationAppError("Employee cannot report to themselves.")

    close_date = event.effective_date - timedelta(days=1)
    if current_solid_line is not None:
        current_solid_line.valid_until = (
            close_date if close_date >= current_solid_line.valid_from else event.effective_date
        )

    session.add(
        HrReportingLines(
            employee_id=event.employee_id,
            manager_employee_id=new_manager_id,
            line_type="SOLID",
            purpose_code=None,
            valid_from=event.effective_date,
            lifecycle_event_id=event.lifecycle_event_id,
            created_by_user_id=caller_user_id,
        )
    )
    return True


async def _rotate_district_crms_grants(
    session: AsyncSession,
    *,
    caller_user_id: UUID,
    employee_id: UUID,
    old_branch_id: str | None,
    new_branch_id: str | None,
    lifecycle_event_id: UUID,
    now: datetime,
) -> None:
    """Update DISTRICT-scoped CRMS persona grants when an employee transfers branches (HR-FR-063)."""
    if not old_branch_id or not new_branch_id or old_branch_id == new_branch_id:
        return

    old_branch_uuid = UUID(old_branch_id)
    new_branch_uuid = UUID(new_branch_id)
    active_grants = (
        await session.execute(
            select(HrAccessGrants).where(
                HrAccessGrants.employee_id == employee_id,
                HrAccessGrants.scope_office_id == old_branch_uuid,
                HrAccessGrants.revoked_at.is_(None),
            )
        )
    ).scalars().all()

    for grant in active_grants:
        grant.revoked_at = now
        enqueue_outbox_event(
            session,
            aggregate_type="ACCESS_GRANT",
            aggregate_id=grant.grant_id,
            event_type="RoleRevoked",
            payload={
                "grant_id": grant.grant_id,
                "employee_id": employee_id,
                "persona_id": grant.persona_id,
                "scope_office_id": old_branch_uuid,
            },
        )
        new_grant = HrAccessGrants(
            employee_id=employee_id,
            persona_id=grant.persona_id,
            scope_office_id=new_branch_uuid,
            granted_by_user_id=caller_user_id,
            reason=f"Mover branch transfer {lifecycle_event_id}",
            valid_from=now,
            created_by_user_id=caller_user_id,
        )
        session.add(new_grant)
        await session.flush()
        enqueue_outbox_event(
            session,
            aggregate_type="ACCESS_GRANT",
            aggregate_id=new_grant.grant_id,
            event_type="RoleGranted",
            payload={
                "grant_id": new_grant.grant_id,
                "employee_id": employee_id,
                "persona_id": grant.persona_id,
                "scope_office_id": new_branch_uuid,
            },
        )


async def apply_lifecycle_event(
    session: AsyncSession,
    caller: CallerIdentity,
    lifecycle_event_id: UUID,
) -> LifecycleEventOut:
    """Apply an approved lifecycle event, update effective-dated rows, and raise MOVER access."""
    event = (
        await session.execute(
            select(HrLifecycleEvents).where(
                HrLifecycleEvents.lifecycle_event_id == lifecycle_event_id
            )
        )
    ).scalar_one_or_none()
    if event is None:
        raise NotFoundError("Lifecycle event")
    await _load_employee_in_company(session, event.employee_id, caller.company_id)

    if event.event_status != "APPROVED":
        raise ConflictError("Only APPROVED lifecycle events can be applied.")

    now = datetime.now(timezone.utc)
    current_assignment, current_solid_line, from_snapshot = (
        await _snapshot_current_assignment_and_manager(session, event.employee_id)
    )
    to_values = event.to_values if isinstance(event.to_values, dict) else {}

    assignment_changed = await _apply_assignment_change(
        session,
        caller_user_id=caller.user_id,
        event=event,
        current_assignment=current_assignment,
        to_values=to_values,
    )
    manager_changed = await _apply_solid_manager_change(
        session,
        caller_user_id=caller.user_id,
        event=event,
        current_solid_line=current_solid_line,
        to_values=to_values,
    )

    roles_add, roles_remove = build_mover_access_delta(from_snapshot, to_values)
    prov_id: UUID | None = None
    if roles_add is not None or roles_remove is not None:
        prov = HrAccessProvisioningRequests(
            employee_id=event.employee_id,
            lifecycle_event_id=event.lifecycle_event_id,
            request_type="MOVER",
            roles_to_add=roles_add,
            roles_to_remove=roles_remove,
            request_status="QUEUED",
            requested_at=now,
            created_by_user_id=caller.user_id,
        )
        session.add(prov)
        await session.flush()
        prov_id = prov.provisioning_request_id
        enqueue_outbox_event(
            session,
            aggregate_type="ACCESS_PROVISIONING",
            aggregate_id=prov.provisioning_request_id,
            event_type="AccessProvisioningRequested",
            payload={
                "provisioning_request_id": prov.provisioning_request_id,
                "employee_id": event.employee_id,
                "lifecycle_event_id": event.lifecycle_event_id,
                "request_type": "MOVER",
                "effective_date": event.effective_date.isoformat(),
            },
        )

    await _rotate_district_crms_grants(
        session,
        caller_user_id=caller.user_id,
        employee_id=event.employee_id,
        old_branch_id=from_snapshot.get("branch_id"),
        new_branch_id=to_values.get("branch_id"),
        lifecycle_event_id=event.lifecycle_event_id,
        now=now,
    )

    arrears_required = bool(
        isinstance(event.from_values, dict) and event.from_values.get("arrears_required")
    )
    if assignment_changed or manager_changed:
        enqueue_outbox_event(
            session,
            aggregate_type="EMPLOYEE",
            aggregate_id=event.employee_id,
            event_type="EmployeeAssignmentChanged",
            payload={
                "employee_id": event.employee_id,
                "lifecycle_event_id": event.lifecycle_event_id,
                "event_type": event.event_type,
                "effective_date": event.effective_date.isoformat(),
                "old_branch_id": from_snapshot.get("branch_id"),
                "new_branch_id": to_values.get("branch_id"),
                "arrears_required": arrears_required,
            },
        )

    event.event_status = "APPLIED"
    event.applied_at = now
    await session.commit()
    await session.refresh(event)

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
        arrears_required=arrears_required,
        provisioning_request_id=prov_id,
    )


async def list_lifecycle_events(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    employee_id: UUID | None = None,
) -> list[LifecycleEventOut]:
    """List lifecycle events within the caller's company and branch ABAC scope."""
    stmt = (
        select(HrLifecycleEvents)
        .join(HrEmployees, HrEmployees.employee_id == HrLifecycleEvents.employee_id)
        .where(HrEmployees.company_id == caller.company_id)
        .order_by(HrLifecycleEvents.effective_date.desc(), HrLifecycleEvents.created_at.desc())
    )
    if employee_id is not None:
        stmt = stmt.where(HrLifecycleEvents.employee_id == employee_id)

    if "HR_ADMIN" not in caller.roles and "COO" not in caller.roles and caller.assigned_branch_ids:
        stmt = stmt.join(
            HrEmployeeAssignments,
            (HrEmployeeAssignments.employee_id == HrEmployees.employee_id)
            & (HrEmployeeAssignments.is_primary.is_(True))
            & (HrEmployeeAssignments.valid_until.is_(None)),
        ).where(HrEmployeeAssignments.branch_id.in_(caller.assigned_branch_ids))

    rows = (await session.execute(stmt)).scalars().all()
    return [
        LifecycleEventOut(
            lifecycle_event_id=row.lifecycle_event_id,
            employee_id=row.employee_id,
            event_type=row.event_type,
            effective_date=row.effective_date,
            from_values=row.from_values,
            to_values=row.to_values,
            reason=row.reason,
            event_status=row.event_status,
            applied_at=row.applied_at,
            arrears_required=bool(
                isinstance(row.from_values, dict) and row.from_values.get("arrears_required")
            ),
        )
        for row in rows
    ]


async def initiate_separation(
    session: AsyncSession,
    caller: CallerIdentity,
    payload: SeparationInitiateRequest,
) -> SeparationOut:
    """Record separation (HR-FSD-016), set employee ON_NOTICE, and create offboarding checklist."""
    emp = await _load_employee_in_company(session, payload.employee_id, caller.company_id)
    if emp.employee_status in {"PRE_JOINING", "SEPARATED"}:
        raise ConflictError(f"Cannot initiate separation when employee is {emp.employee_status}.")

    existing_open = (
        await session.execute(
            select(HrSeparations.separation_id).where(
                HrSeparations.employee_id == payload.employee_id,
                HrSeparations.separation_status.in_(("ON_NOTICE", "CLEARED")),
            )
        )
    ).scalar_one_or_none()
    if existing_open is not None:
        raise ConflictError("An active separation record already exists for this employee.")

    event = HrLifecycleEvents(
        employee_id=payload.employee_id,
        event_type="SEPARATION",
        effective_date=payload.last_working_day,
        from_values={"employee_status": emp.employee_status},
        to_values={
            "employee_status": "ON_NOTICE",
            "separation_type": payload.separation_type,
            "last_working_day": payload.last_working_day.isoformat(),
        },
        reason=payload.reason,
        event_status="APPROVED",
        created_by_user_id=caller.user_id,
    )
    session.add(event)
    await session.flush()

    separation = HrSeparations(
        employee_id=payload.employee_id,
        lifecycle_event_id=event.lifecycle_event_id,
        separation_type=payload.separation_type,
        notice_date=payload.notice_date,
        last_working_day=payload.last_working_day,
        exit_time=payload.exit_time,
        exit_interview_notes=payload.exit_interview_notes,
        fnf_status="PENDING",
        separation_status="ON_NOTICE",
        created_by_user_id=caller.user_id,
    )
    session.add(separation)
    emp.employee_status = "ON_NOTICE"
    emp.separation_date = payload.last_working_day
    await session.flush()

    checklist_id = await instantiate_checklist_from_template(
        session,
        employee_id=payload.employee_id,
        checklist_type="OFFBOARDING",
        reference_date=payload.last_working_day,
        created_by_user_id=caller.user_id,
    )

    await session.commit()
    await session.refresh(separation)
    return SeparationOut(
        separation_id=separation.separation_id,
        employee_id=separation.employee_id,
        lifecycle_event_id=separation.lifecycle_event_id,
        separation_type=separation.separation_type,
        notice_date=separation.notice_date,
        last_working_day=separation.last_working_day,
        exit_time=separation.exit_time,
        exit_interview_notes=separation.exit_interview_notes,
        fnf_status=separation.fnf_status,
        separation_status=separation.separation_status,
        checklist_id=checklist_id,
    )


async def execute_leaver_exit(
    session: AsyncSession,
    caller: CallerIdentity,
    separation_id: UUID,
    payload: LeaverExecuteRequest,
    *,
    revoked_at_override: datetime | None = None,
) -> SeparationOut:
    """Finalize exit, revoke shared user/CRMS access within 1h SLA, and emit EmployeeSeparated."""
    separation = (
        await session.execute(
            select(HrSeparations).where(HrSeparations.separation_id == separation_id)
        )
    ).scalar_one_or_none()
    if separation is None:
        raise NotFoundError("Separation record")

    emp = await _load_employee_in_company(session, separation.employee_id, caller.company_id)
    if separation.separation_status != "ON_NOTICE":
        raise ConflictError("Leaver exit has already been executed.")

    if payload.require_clearance_complete and separation.separation_type not in {"TERMINATION", "DEATH"}:
        open_clearance = (
            await session.execute(
                select(HrChecklistItems.item_id)
                .join(HrChecklists, HrChecklists.checklist_id == HrChecklistItems.checklist_id)
                .where(
                    HrChecklists.employee_id == emp.employee_id,
                    HrChecklists.checklist_type == "OFFBOARDING",
                    HrChecklists.checklist_status == "OPEN",
                    HrChecklistItems.item_status == "OPEN",
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if open_clearance is not None:
            raise ConflictError(
                "Offboarding clearance checklist has incomplete items.",
                code="OFFBOARDING_CLEARANCE_INCOMPLETE",
            )

    now = revoked_at_override or datetime.now(timezone.utc)
    exit_time = payload.exit_time or separation.exit_time or now
    sla_within_1h = compute_leaver_sla_status(exit_time=exit_time, revoked_at=now)
    separation.exit_time = exit_time

    # Close active assignments and reporting lines without deleting history.
    active_assignments = (
        await session.execute(
            select(HrEmployeeAssignments).where(
                HrEmployeeAssignments.employee_id == emp.employee_id,
                HrEmployeeAssignments.valid_until.is_(None),
            )
        )
    ).scalars().all()
    primary_branch_id = next((a.branch_id for a in active_assignments if a.is_primary), None)
    for assignment in active_assignments:
        assignment.valid_until = (
            separation.last_working_day
            if separation.last_working_day >= assignment.valid_from
            else assignment.valid_from
        )

    active_lines = (
        await session.execute(
            select(HrReportingLines).where(
                HrReportingLines.employee_id == emp.employee_id,
                HrReportingLines.valid_until.is_(None),
            )
        )
    ).scalars().all()
    for line in active_lines:
        line.valid_until = (
            separation.last_working_day
            if separation.last_working_day >= line.valid_from
            else line.valid_from
        )

    # Revoke active CRMS persona grants immediately (HR-FR-063).
    active_grants = (
        await session.execute(
            select(HrAccessGrants).where(
                HrAccessGrants.employee_id == emp.employee_id,
                HrAccessGrants.revoked_at.is_(None),
            )
        )
    ).scalars().all()
    for grant in active_grants:
        grant.revoked_at = now
        enqueue_outbox_event(
            session,
            aggregate_type="ACCESS_GRANT",
            aggregate_id=grant.grant_id,
            event_type="RoleRevoked",
            payload={
                "grant_id": grant.grant_id,
                "employee_id": emp.employee_id,
                "persona_id": grant.persona_id,
                "reason": "LEAVER_SEPARATION",
            },
        )

    prov = HrAccessProvisioningRequests(
        employee_id=emp.employee_id,
        lifecycle_event_id=separation.lifecycle_event_id,
        request_type="LEAVER",
        roles_to_remove={"revoke_all_roles": True, "disable_shared_user": True},
        request_status="QUEUED",
        requested_at=now,
        created_by_user_id=caller.user_id,
    )
    session.add(prov)
    await session.flush()

    enqueue_outbox_event(
        session,
        aggregate_type="ACCESS_PROVISIONING",
        aggregate_id=prov.provisioning_request_id,
        event_type="AccessProvisioningRequested",
        payload={
            "provisioning_request_id": prov.provisioning_request_id,
            "employee_id": emp.employee_id,
            "lifecycle_event_id": separation.lifecycle_event_id,
            "request_type": "LEAVER",
            "disable_shared_user": True,
            "exit_time": exit_time.isoformat(),
            "sla_deadline_minutes": 60,
            "sla_within_1h": sla_within_1h,
        },
    )
    enqueue_outbox_event(
        session,
        aggregate_type="EMPLOYEE",
        aggregate_id=emp.employee_id,
        event_type="EmployeeSeparated",
        payload={
            "employee_id": emp.employee_id,
            "separation_id": separation.separation_id,
            "separation_type": separation.separation_type,
            "branch_id": primary_branch_id,
            "last_working_day": separation.last_working_day.isoformat(),
            "exit_time": exit_time.isoformat(),
            "crms_return_open_sourcing_records_to_district_manager": True,
        },
    )

    emp.employee_status = "SEPARATED"
    separation.separation_status = "CLOSED" if separation.fnf_status == "PAID" else "CLEARED"

    event = (
        await session.execute(
            select(HrLifecycleEvents).where(
                HrLifecycleEvents.lifecycle_event_id == separation.lifecycle_event_id
            )
        )
    ).scalar_one_or_none()
    if event is not None:
        event.event_status = "APPLIED"
        event.applied_at = now

    await session.commit()
    await session.refresh(separation)
    return SeparationOut(
        separation_id=separation.separation_id,
        employee_id=separation.employee_id,
        lifecycle_event_id=separation.lifecycle_event_id,
        separation_type=separation.separation_type,
        notice_date=separation.notice_date,
        last_working_day=separation.last_working_day,
        exit_time=separation.exit_time,
        exit_interview_notes=separation.exit_interview_notes,
        fnf_status=separation.fnf_status,
        separation_status=separation.separation_status,
        provisioning_request_id=prov.provisioning_request_id,
        leaver_sla_within_1h=sla_within_1h,
    )


async def update_fnf_status(
    session: AsyncSession,
    caller: CallerIdentity,
    separation_id: UUID,
    payload: FnfStatusUpdateRequest,
) -> SeparationOut:
    """Update full-and-final payroll settlement status (`CALCULATED` -> `PAID`)."""
    separation = (
        await session.execute(
            select(HrSeparations).where(HrSeparations.separation_id == separation_id)
        )
    ).scalar_one_or_none()
    if separation is None:
        raise NotFoundError("Separation record")
    await _load_employee_in_company(session, separation.employee_id, caller.company_id)

    separation.fnf_status = payload.fnf_status
    if payload.fnf_status == "PAID" and separation.separation_status == "CLEARED":
        separation.separation_status = "CLOSED"

    await session.commit()
    await session.refresh(separation)
    return SeparationOut(
        separation_id=separation.separation_id,
        employee_id=separation.employee_id,
        lifecycle_event_id=separation.lifecycle_event_id,
        separation_type=separation.separation_type,
        notice_date=separation.notice_date,
        last_working_day=separation.last_working_day,
        exit_time=separation.exit_time,
        exit_interview_notes=separation.exit_interview_notes,
        fnf_status=separation.fnf_status,
        separation_status=separation.separation_status,
    )


async def get_separation(
    session: AsyncSession,
    caller: CallerIdentity,
    separation_id: UUID,
) -> SeparationOut:
    """Retrieve a separation record; CONFIDENTIAL exit notes stripped for non-HR viewers."""
    separation = (
        await session.execute(
            select(HrSeparations).where(HrSeparations.separation_id == separation_id)
        )
    ).scalar_one_or_none()
    if separation is None:
        raise NotFoundError("Separation record")
    await _load_employee_in_company(session, separation.employee_id, caller.company_id)

    include_notes = "HR_ADMIN" in caller.roles
    return SeparationOut(
        separation_id=separation.separation_id,
        employee_id=separation.employee_id,
        lifecycle_event_id=separation.lifecycle_event_id,
        separation_type=separation.separation_type,
        notice_date=separation.notice_date,
        last_working_day=separation.last_working_day,
        exit_time=separation.exit_time,
        exit_interview_notes=separation.exit_interview_notes if include_notes else None,
        fnf_status=separation.fnf_status,
        separation_status=separation.separation_status,
    )
