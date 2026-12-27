"""Submodule B2.2 — Approved Mover Execution, Assignments, Reporting Lines & CRMS Rotation."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import ConnectorBundle
from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ValidationAppError
from app.models.h1_org import HrReportingLines
from app.models.h2_employees import HrEmployeeAssignments
from app.models.h4_lifecycle import HrAccessProvisioningRequests, HrLifecycleEvents
from app.models.h12_district import HrAccessGrants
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

    session.add(
        HrEmployeeAssignments(
            employee_id=event.employee_id,
            branch_id=new_branch,
            department_id=_resolve_opt_uuid(to_values, "department_id", current_assignment.department_id if current_assignment else None),
            team_id=_resolve_opt_uuid(to_values, "team_id", current_assignment.team_id if current_assignment else None),
            designation_id=new_desig,
            position_id=_resolve_opt_uuid(to_values, "position_id", current_assignment.position_id if current_assignment else None),
            grade_id=_resolve_opt_uuid(to_values, "grade_id", current_assignment.grade_id if current_assignment else None),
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


async def apply_lifecycle_event(
    session: AsyncSession,
    caller: CallerIdentity,
    lifecycle_event_id: UUID,
    *,
    connectors: ConnectorBundle | None = None,
) -> LifecycleEventOut:
    """Apply an approved lifecycle event, update effective-dated rows, and raise MOVER access."""
    event = await load_event_in_company(session, lifecycle_event_id, caller.company_id, for_update=True)
    if event.event_status != "APPROVED":
        raise ConflictError("Only APPROVED lifecycle events can be applied.")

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
