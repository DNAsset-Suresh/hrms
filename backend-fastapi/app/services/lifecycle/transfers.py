"""Submodule B2.2 — Approved Mover Execution, Assignments, Reporting Lines & CRMS Rotation."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import ConnectorBundle
from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, NotFoundError, ValidationAppError
from app.models.h1_org import HrBranches, HrDepartments, HrReportingLines
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h4_lifecycle import HrAccessProvisioningRequests, HrLifecycleEvents
from app.models.h12_district import HrAccessGrants
from app.pdp.rls import apply_caller_rls_context
from app.schemas.lifecycle import LifecycleEventOut
from app.services.lifecycle.connectors import (
    MoverDispatchRequest,
    RotatedGrantDelta,
    dispatch_mover_connectors,
)
from app.services.lifecycle.events import (
    build_mover_access_delta,
    load_event_in_company,
    snapshot_current_assignment_and_manager,
    to_lifecycle_event_out,
)
from app.services.organisation.departments import assert_unit_accepts_people
from app.services.organisation.designations import assert_designation_assignable
from app.services.organisation.seats import SeatClaim, resolve_move_seat, sync_seats
from app.services.outbox import enqueue_outbox_event

_ASSIGNMENT_CHANGE_KEYS = frozenset({
    "branch_id",
    "department_id",
    "team_id",
    "designation_id",
    "position_id",
    "grade_id",
})


def _parse_uuid(raw: Any, *, field: str) -> UUID:
    try:
        return UUID(str(raw))
    except (TypeError, ValueError) as exc:
        raise ValidationAppError(f"Invalid UUID for '{field}' in lifecycle event payload.") from exc


def _resolve_opt_uuid(
    to_values: dict[str, Any], field: str, current_value: UUID | None
) -> UUID | None:
    if to_values.get(field) is not None:
        return _parse_uuid(to_values[field], field=field)
    return current_value


async def _resolve_unit(
    session: AsyncSession,
    current: HrEmployeeAssignments | None,
    to_values: dict[str, Any],
    new_branch: UUID,
) -> tuple[UUID | None, UUID | None]:
    """Keep the department and team only while the unit above them is unchanged, then check them."""
    old_branch = current.branch_id if current else None
    old_department = current.department_id if current else None
    old_team = current.team_id if current else None
    moved = new_branch != old_branch
    department_id = _resolve_opt_uuid(to_values, "department_id", None if moved else old_department)
    team_kept = not moved and department_id == old_department
    team_id = _resolve_opt_uuid(to_values, "team_id", old_team if team_kept else None)
    if moved or department_id != old_department or team_id != old_team:
        await assert_unit_accepts_people(
            session, branch_id=new_branch, department_id=department_id, team_id=team_id
        )
    return department_id, team_id


async def _apply_assignment_change(
    session: AsyncSession,
    *,
    caller_user_id: UUID,
    event: HrLifecycleEvents,
    current_assignment: HrEmployeeAssignments | None,
    to_values: dict[str, Any],
) -> bool:
    if not (_ASSIGNMENT_CHANGE_KEYS & set(to_values.keys())):
        return False

    close_date = event.effective_date - timedelta(days=1)
    if current_assignment is not None:
        current_assignment.valid_until = (
            close_date if close_date >= current_assignment.valid_from else event.effective_date
        )

    new_branch = _resolve_opt_uuid(to_values, "branch_id", current_assignment.branch_id if current_assignment else None)
    new_desig = _resolve_opt_uuid(to_values, "designation_id", current_assignment.designation_id if current_assignment else None)
    if new_branch is None or new_desig is None:
        raise ValidationAppError("Lifecycle assignment change requires branch_id and designation_id.")

    department_id, team_id = await _resolve_unit(session, current_assignment, to_values, new_branch)
    claim = SeatClaim(
        _resolve_opt_uuid(to_values, "position_id", None), new_branch, new_desig, event.effective_date,
        department_id, team_id, None, event.employee_id,
        current_assignment.assignment_id if current_assignment else None,
    )
    position_id, department_id, team_id = await resolve_move_seat(session, current_assignment, claim)
    session.add(
        HrEmployeeAssignments(
            employee_id=event.employee_id,
            branch_id=new_branch,
            department_id=department_id,
            team_id=team_id,
            designation_id=new_desig,
            position_id=position_id,
            grade_id=_resolve_opt_uuid(to_values, "grade_id", current_assignment.grade_id if current_assignment else None),
            is_primary=True,
            valid_from=event.effective_date,
            lifecycle_event_id=event.lifecycle_event_id,
            created_by_user_id=caller_user_id,
        )
    )
    await sync_seats(session, [position_id, current_assignment.position_id if current_assignment else None])
    return True


async def _apply_solid_manager_change(
    session: AsyncSession,
    *,
    caller_user_id: UUID,
    event: HrLifecycleEvents,
    current_solid_line: HrReportingLines | None,
    to_values: dict[str, Any],
) -> bool:
    raw_mgr = to_values.get("manager_employee_id")
    if not raw_mgr:
        return False

    new_manager_id = _parse_uuid(raw_mgr, field="manager_employee_id")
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


async def _rotate_single_grant(
    session: AsyncSession,
    *,
    grant: HrAccessGrants,
    caller_user_id: UUID,
    new_branch_uuid: UUID,
    lifecycle_event_id: UUID,
    now: datetime,
) -> list[RotatedGrantDelta]:
    grant.revoked_at = now
    enqueue_outbox_event(
        session,
        aggregate_type="ACCESS_GRANT",
        aggregate_id=grant.grant_id,
        event_type="RoleRevoked",
        payload={
            "grant_id": grant.grant_id,
            "employee_id": grant.employee_id,
            "persona_id": grant.persona_id,
            "scope_office_id": grant.scope_office_id,
        },
    )
    new_grant = HrAccessGrants(
        employee_id=grant.employee_id,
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
            "employee_id": grant.employee_id,
            "persona_id": grant.persona_id,
            "scope_office_id": new_branch_uuid,
        },
    )
    return [
        RotatedGrantDelta(persona_id=grant.persona_id, grant_status="REVOKED", scope_office_id=grant.scope_office_id),
        RotatedGrantDelta(persona_id=grant.persona_id, grant_status="ACTIVE", scope_office_id=new_branch_uuid),
    ]


# @nist ac-2 "Rotate branch-scoped CRMS persona grants when an employee transfers"
async def _rotate_district_crms_grants(
    session: AsyncSession,
    *,
    caller_user_id: UUID,
    employee_id: UUID,
    old_branch_id: str | None,
    new_branch_id: str | None,
    lifecycle_event_id: UUID,
    now: datetime,
) -> list[RotatedGrantDelta]:
    if not old_branch_id or not new_branch_id or old_branch_id == new_branch_id:
        return []
    old_uuid = _parse_uuid(old_branch_id, field="old_branch_id")
    new_uuid = _parse_uuid(new_branch_id, field="new_branch_id")
    grants = (
        await session.execute(
            select(HrAccessGrants).where(
                HrAccessGrants.employee_id == employee_id,
                HrAccessGrants.scope_office_id == old_uuid,
                HrAccessGrants.revoked_at.is_(None),
            )
        )
    ).scalars().all()
    rotated: list[RotatedGrantDelta] = []
    for grant in grants:
        rotated.extend(
            await _rotate_single_grant(
                session,
                grant=grant,
                caller_user_id=caller_user_id,
                new_branch_uuid=new_uuid,
                lifecycle_event_id=lifecycle_event_id,
                now=now,
            )
        )
    return rotated


# @nist au-2 "Emit atomic MOVER provisioning request & assignment delta outbox events"
async def _enqueue_mover_provisioning(
    session: AsyncSession,
    *,
    caller_user_id: UUID,
    event: HrLifecycleEvents,
    from_snapshot: dict[str, Any],
    to_values: dict[str, Any],
    now: datetime,
) -> UUID | None:
    roles_add, roles_remove = build_mover_access_delta(from_snapshot, to_values)
    if roles_add is None and roles_remove is None:
        return None

    prov = HrAccessProvisioningRequests(
        employee_id=event.employee_id,
        lifecycle_event_id=event.lifecycle_event_id,
        request_type="MOVER",
        roles_to_add=roles_add,
        roles_to_remove=roles_remove,
        request_status="QUEUED",
        requested_at=now,
        created_by_user_id=caller_user_id,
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
            "employee_id": event.employee_id,
            "lifecycle_event_id": event.lifecycle_event_id,
            "request_type": "MOVER",
            "effective_date": event.effective_date.isoformat(),
        },
    )
    return prov.provisioning_request_id


def _enqueue_assignment_changed(
    session: AsyncSession,
    *,
    event: HrLifecycleEvents,
    old_branch_id: str | None,
    new_branch_id: str | None,
    arrears: bool,
) -> None:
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
            "old_branch_id": old_branch_id,
            "new_branch_id": new_branch_id,
            "arrears_required": arrears,
        },
    )


async def _execute_mover_mutations(
    session: AsyncSession, *, caller_user_id: UUID, event: HrLifecycleEvents, now: datetime
) -> tuple[UUID | None, list[RotatedGrantDelta], bool, dict[str, Any]]:
    asgn, solid, snap = await snapshot_current_assignment_and_manager(session, event.employee_id)
    to_val = event.to_values if isinstance(event.to_values, dict) else {}
    asgn_changed = await _apply_assignment_change(
        session, caller_user_id=caller_user_id, event=event, current_assignment=asgn, to_values=to_val
    )
    mgr_changed = await _apply_solid_manager_change(
        session, caller_user_id=caller_user_id, event=event, current_solid_line=solid, to_values=to_val
    )
    prov_id = await _enqueue_mover_provisioning(
        session, caller_user_id=caller_user_id, event=event, from_snapshot=snap, to_values=to_val, now=now
    )
    rotated_grants = await _rotate_district_crms_grants(
        session,
        caller_user_id=caller_user_id,
        employee_id=event.employee_id,
        old_branch_id=snap.get("branch_id"),
        new_branch_id=to_val.get("branch_id"),
        lifecycle_event_id=event.lifecycle_event_id,
        now=now,
    )
    arrears = bool(isinstance(event.from_values, dict) and event.from_values.get("arrears_required"))
    if asgn_changed or mgr_changed:
        _enqueue_assignment_changed(
            session,
            event=event,
            old_branch_id=snap.get("branch_id"),
            new_branch_id=to_val.get("branch_id"),
            arrears=arrears,
        )
    event.event_status = "APPLIED"
    event.applied_at = now
    return prov_id, rotated_grants, arrears, to_val


async def _validate_mover_target_refs(
    session: AsyncSession, company_id: UUID, to_val: dict[str, Any], *, employee_id: UUID
) -> None:
    if to_val.get("branch_id") is not None:
        bid = _parse_uuid(to_val["branch_id"], field="branch_id")
        branch_status = (
            await session.execute(
                select(HrBranches.branch_status).where(
                    HrBranches.branch_id == bid,
                    HrBranches.company_id == company_id,
                )
            )
        ).scalar_one_or_none()
        if branch_status is None:
            raise NotFoundError("Branch")
        if branch_status != "ACTIVE":
            raise ConflictError(
                "Branch is not active for employee assignments.",
                code="BRANCH_NOT_ACTIVE",
            )
    if to_val.get("designation_id") is not None:
        did = _parse_uuid(to_val["designation_id"], field="designation_id")
        await assert_designation_assignable(session, company_id, did, held_by_employee_id=employee_id)
    if to_val.get("department_id") is not None:
        dep_id = _parse_uuid(to_val["department_id"], field="department_id")
        if (await session.execute(select(HrDepartments.department_id).where(HrDepartments.department_id == dep_id, HrDepartments.company_id == company_id))).scalar_one_or_none() is None:
            raise NotFoundError("Department")
    if to_val.get("manager_employee_id") is not None:
        mid = _parse_uuid(to_val["manager_employee_id"], field="manager_employee_id")
        if (await session.execute(select(HrEmployees.employee_id).where(HrEmployees.employee_id == mid, HrEmployees.company_id == company_id))).scalar_one_or_none() is None:
            raise NotFoundError("Manager employee")


async def apply_lifecycle_event(
    session: AsyncSession,
    caller: CallerIdentity,
    lifecycle_event_id: UUID,
    *,
    connectors: ConnectorBundle | None = None,
) -> LifecycleEventOut:
    """Apply an approved lifecycle event, update effective-dated rows, and raise MOVER access."""
    await apply_caller_rls_context(session, caller)
    event = await load_event_in_company(session, lifecycle_event_id, caller.company_id, for_update=True)
    if event.event_status != "APPROVED":
        raise ConflictError("Only APPROVED lifecycle events can be applied.")
    await _validate_mover_target_refs(
        session,
        caller.company_id,
        event.to_values if isinstance(event.to_values, dict) else {},
        employee_id=event.employee_id,
    )

    now = datetime.now(UTC)
    prov_id, rotated_grants, arrears, to_val = await _execute_mover_mutations(
        session, caller_user_id=caller.user_id, event=event, now=now
    )
    await session.commit()
    await session.refresh(event)
    await dispatch_mover_connectors(
        session,
        MoverDispatchRequest(
            actor_user_id=caller.user_id,
            employee_id=event.employee_id,
            lifecycle_event_id=event.lifecycle_event_id,
            event_type=event.event_type,
            prov_id=prov_id,
            requested_roles=tuple(str(r) for r in (to_val.get("roles_to_add") or ())),
            rotated_grants=rotated_grants,
            now=now,
        ),
        connectors=connectors,
    )
    return to_lifecycle_event_out(event, arrears_required=arrears, provisioning_request_id=prov_id)
