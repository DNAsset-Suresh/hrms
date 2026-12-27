"""Submodule B2.3 — Separations, <=1h Leaver Access Revocation & F&F Settlement Status."""

from __future__ import annotations

from datetime import UTC, date, datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import ConnectorBundle
from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, NotFoundError
from app.models.h1_org import HrReportingLines
from app.models.h2_employees import HrEmployeeAssignments, HrEmployees
from app.models.h3_talent import HrChecklistItems, HrChecklists
from app.models.h4_lifecycle import (
    HrAccessProvisioningRequests,
    HrLifecycleEvents,
    HrSeparations,
)
from app.models.h12_district import HrAccessGrants
from app.pdp.dependencies import assert_any_role_permission, has_any_role_permission
from app.pdp.rls import apply_caller_rls_context
from app.schemas.lifecycle import (
    FnfStatusUpdateRequest,
    LeaverExecuteRequest,
    SeparationInitiateRequest,
    SeparationOut,
)
from app.services.employee.directory import (
    enforce_employee_access,
    load_employee_and_primary_assignment,
)
from app.services.lifecycle.connectors import (
    LeaverDispatchRequest,
    RotatedGrantDelta,
    dispatch_leaver_connectors,
)
from app.services.lifecycle.events import (
    apply_lifecycle_employee_abac,
    compute_leaver_sla_status,
    load_employee_in_company,
)
from app.services.organisation.seats import sync_seats
from app.services.outbox import enqueue_outbox_event
from app.services.talent import instantiate_checklist_from_template


def _to_separation_out(
    separation: HrSeparations,
    *,
    include_exit_notes: bool = True,
    checklist_id: UUID | None = None,
    provisioning_request_id: UUID | None = None,
    leaver_sla_within_1h: bool | None = None,
) -> SeparationOut:
    return SeparationOut(
        separation_id=separation.separation_id,
        employee_id=separation.employee_id,
        lifecycle_event_id=separation.lifecycle_event_id,
        separation_type=separation.separation_type,
        notice_date=separation.notice_date,
        last_working_day=separation.last_working_day,
        exit_time=separation.exit_time,
        exit_interview_notes=separation.exit_interview_notes if include_exit_notes else None,
        fnf_status=separation.fnf_status,
        separation_status=separation.separation_status,
        checklist_id=checklist_id,
        provisioning_request_id=provisioning_request_id,
        leaver_sla_within_1h=leaver_sla_within_1h,
    )


async def _load_separation_and_employee(
    session: AsyncSession,
    separation_id: UUID,
    company_id: UUID,
    *,
    for_update: bool = False,
) -> tuple[HrSeparations, HrEmployees]:
    stmt = select(HrSeparations).where(HrSeparations.separation_id == separation_id)
    if for_update:
        stmt = stmt.with_for_update()
    separation = (await session.execute(stmt)).scalar_one_or_none()
    if separation is None:
        raise NotFoundError("Separation record")
    emp = await load_employee_in_company(session, separation.employee_id, company_id)
    return separation, emp


async def _create_separation_event_and_row(
    session: AsyncSession,
    caller_user_id: UUID,
    emp: HrEmployees,
    payload: SeparationInitiateRequest,
) -> HrSeparations:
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
        created_by_user_id=caller_user_id,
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
        created_by_user_id=caller_user_id,
    )
    session.add(separation)
    emp.employee_status = "ON_NOTICE"
    emp.separation_date = payload.last_working_day
    await session.flush()
    return separation


async def initiate_separation(
    session: AsyncSession, caller: CallerIdentity, payload: SeparationInitiateRequest
) -> SeparationOut:
    """Record separation (HR-FSD-016), set employee ON_NOTICE, and create offboarding checklist."""
    await apply_caller_rls_context(session, caller)
    emp = await load_employee_in_company(session, payload.employee_id, caller.company_id)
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

    separation = await _create_separation_event_and_row(session, caller.user_id, emp, payload)
    checklist_id = await instantiate_checklist_from_template(
        session,
        employee_id=payload.employee_id,
        checklist_type="OFFBOARDING",
        reference_date=payload.last_working_day,
        created_by_user_id=caller.user_id,
    )
    await session.commit()
    await session.refresh(separation)
    return _to_separation_out(separation, checklist_id=checklist_id)


async def _assert_clearance_complete(
    session: AsyncSession, emp_id: UUID, separation: HrSeparations, require_complete: bool
) -> None:
    if not require_complete or separation.separation_type in {"TERMINATION", "DEATH"}:
        return
    open_item = (
        await session.execute(
            select(HrChecklistItems.item_id)
            .join(HrChecklists, HrChecklists.checklist_id == HrChecklistItems.checklist_id)
            .where(
                HrChecklists.employee_id == emp_id,
                HrChecklists.checklist_type == "OFFBOARDING",
                HrChecklists.checklist_status == "OPEN",
                HrChecklistItems.item_status == "OPEN",
            )
            .limit(1)
        )
    ).scalar_one_or_none()
    if open_item is not None:
        raise ConflictError(
            "Offboarding clearance checklist has incomplete items.",
            code="OFFBOARDING_CLEARANCE_INCOMPLETE",
        )


async def _close_active_work_history(
    session: AsyncSession, emp_id: UUID, last_working_day: date
) -> tuple[UUID | None, list[UUID | None]]:
    assignments = (
        await session.execute(
            select(HrEmployeeAssignments).where(
                HrEmployeeAssignments.employee_id == emp_id,
                HrEmployeeAssignments.valid_until.is_(None),
            )
        )
    ).scalars().all()
    primary_branch_id = next((a.branch_id for a in assignments if a.is_primary), None)
    for assignment in assignments:
        assignment.valid_until = max(last_working_day, assignment.valid_from)

    lines = (
        await session.execute(
            select(HrReportingLines).where(
                HrReportingLines.employee_id == emp_id,
                HrReportingLines.valid_until.is_(None),
            )
        )
    ).scalars().all()
    for line in lines:
        line.valid_until = max(last_working_day, line.valid_from)
    return primary_branch_id, [a.position_id for a in assignments]


# @nist ac-2 "Revoke CRMS personas on employee separation"
async def _revoke_active_crms_grants(
    session: AsyncSession, emp_id: UUID, now: datetime
) -> list[RotatedGrantDelta]:
    active_grants = (
        await session.execute(
            select(HrAccessGrants).where(
                HrAccessGrants.employee_id == emp_id,
                HrAccessGrants.revoked_at.is_(None),
            )
        )
    ).scalars().all()
    revoked: list[RotatedGrantDelta] = []
    for grant in active_grants:
        grant.revoked_at = now
        enqueue_outbox_event(
            session,
            aggregate_type="ACCESS_GRANT",
            aggregate_id=grant.grant_id,
            event_type="RoleRevoked",
            payload={"grant_id": grant.grant_id, "employee_id": emp_id, "persona_id": grant.persona_id, "reason": "LEAVER_SEPARATION"},
        )
        revoked.append(RotatedGrantDelta(persona_id=grant.persona_id, grant_status="REVOKED", scope_office_id=grant.scope_office_id))
    return revoked


def _emit_leaver_outbox_events(
    session: AsyncSession,
    *,
    separation: HrSeparations,
    prov_id: UUID,
    emp_id: UUID,
    primary_branch_id: UUID | None,
    exit_time: datetime,
    sla_within_1h: bool,
) -> None:
    enqueue_outbox_event(
        session,
        aggregate_type="ACCESS_PROVISIONING",
        aggregate_id=prov_id,
        event_type="AccessProvisioningRequested",
        payload={
            "provisioning_request_id": prov_id, "employee_id": emp_id, "lifecycle_event_id": separation.lifecycle_event_id,
            "request_type": "LEAVER", "disable_shared_user": True, "exit_time": exit_time.isoformat(),
            "sla_deadline_minutes": 60, "sla_within_1h": sla_within_1h,
        },
    )
    enqueue_outbox_event(
        session,
        aggregate_type="EMPLOYEE",
        aggregate_id=emp_id,
        event_type="EmployeeSeparated",
        payload={
            "employee_id": emp_id, "separation_id": separation.separation_id, "separation_type": separation.separation_type,
            "branch_id": primary_branch_id, "last_working_day": separation.last_working_day.isoformat(),
            "exit_time": exit_time.isoformat(), "crms_return_open_sourcing_records_to_district_manager": True,
        },
    )


# @nist au-2 "Queue <=1h shared user disable and emit EmployeeSeparated outbox events"
async def _revoke_grants_and_emit_leaver(
    session: AsyncSession,
    *,
    caller_user_id: UUID,
    separation: HrSeparations,
    emp_id: UUID,
    primary_branch_id: UUID | None,
    exit_time: datetime,
    sla_within_1h: bool,
    now: datetime,
) -> tuple[UUID, list[RotatedGrantDelta]]:
    revoked_grants = await _revoke_active_crms_grants(session, emp_id, now)
    prov = HrAccessProvisioningRequests(
        employee_id=emp_id,
        lifecycle_event_id=separation.lifecycle_event_id,
        request_type="LEAVER",
        roles_to_remove={"revoke_all_roles": True, "disable_shared_user": True},
        request_status="QUEUED",
        requested_at=now,
        created_by_user_id=caller_user_id,
    )
    session.add(prov)
    await session.flush()
    _emit_leaver_outbox_events(
        session,
        separation=separation,
        prov_id=prov.provisioning_request_id,
        emp_id=emp_id,
        primary_branch_id=primary_branch_id,
        exit_time=exit_time,
        sla_within_1h=sla_within_1h,
    )
    return prov.provisioning_request_id, revoked_grants


async def _finalise_separation_records(
    session: AsyncSession, separation: HrSeparations, emp: HrEmployees, now: datetime
) -> None:
    emp.employee_status = "SEPARATED"
    separation.separation_status = "CLOSED" if separation.fnf_status == "PAID" else "CLEARED"
    event = (
        await session.execute(
            select(HrLifecycleEvents).where(HrLifecycleEvents.lifecycle_event_id == separation.lifecycle_event_id)
        )
    ).scalar_one_or_none()
    if event is not None:
        event.event_status = "APPLIED"
        event.applied_at = now


async def execute_leaver_exit(
    session: AsyncSession,
    caller: CallerIdentity,
    separation_id: UUID,
    payload: LeaverExecuteRequest,
    *,
    revoked_at_override: datetime | None = None,
    connectors: ConnectorBundle | None = None,
) -> SeparationOut:
    """Finalize exit, revoke shared user/CRMS access within 1h SLA, and emit EmployeeSeparated."""
    await apply_caller_rls_context(session, caller)
    separation, emp = await _load_separation_and_employee(
        session, separation_id, caller.company_id, for_update=True
    )
    if separation.separation_status != "ON_NOTICE":
        raise ConflictError("Leaver exit has already been executed.")
    await _assert_clearance_complete(session, emp.employee_id, separation, payload.require_clearance_complete)

    now = revoked_at_override or datetime.now(UTC)
    exit_time = payload.exit_time or separation.exit_time or now
    sla_within_1h = compute_leaver_sla_status(exit_time=exit_time, revoked_at=now)
    separation.exit_time = exit_time
    primary_branch_id, seat_ids = await _close_active_work_history(session, emp.employee_id, separation.last_working_day)
    prov_id, revoked_grants = await _revoke_grants_and_emit_leaver(
        session, caller_user_id=caller.user_id, separation=separation, emp_id=emp.employee_id, primary_branch_id=primary_branch_id, exit_time=exit_time, sla_within_1h=sla_within_1h, now=now
    )
    await _finalise_separation_records(session, separation, emp, now)
    await sync_seats(session, seat_ids)  # after the employee is SEPARATED, so the seat reads vacant
    await session.commit()
    await session.refresh(separation)
    await dispatch_leaver_connectors(
        session, LeaverDispatchRequest(actor_user_id=caller.user_id, employee_id=emp.employee_id, separation_id=separation.separation_id, prov_id=prov_id, primary_branch_id=primary_branch_id, revoked_grants=revoked_grants, exit_time=exit_time), connectors=connectors
    )
    return _to_separation_out(separation, provisioning_request_id=prov_id, leaver_sla_within_1h=sla_within_1h)


async def update_fnf_status(
    session: AsyncSession, caller: CallerIdentity, separation_id: UUID, payload: FnfStatusUpdateRequest
) -> SeparationOut:
    """Update full-and-final payroll settlement status (`PENDING` -> `CALCULATED` -> `PAID`)."""
    await apply_caller_rls_context(session, caller)
    separation, _ = await _load_separation_and_employee(session, separation_id, caller.company_id, for_update=True)
    if separation.fnf_status == "PAID" and payload.fnf_status != "PAID":
        raise ConflictError("Settled PAID F&F status cannot be reverted.")
    if payload.fnf_status == "PAID" and separation.separation_status == "ON_NOTICE":
        raise ConflictError("Cannot mark F&F as PAID before leaver exit clearance.")
    separation.fnf_status = payload.fnf_status
    if payload.fnf_status == "PAID" and separation.separation_status == "CLEARED":
        separation.separation_status = "CLOSED"
    await session.commit()
    await session.refresh(separation)
    return _to_separation_out(separation)


# @nist ac-6 "Enforce employee branch/dept ABAC and strip exit notes for non-HR_ADMIN callers"
async def get_separation(session: AsyncSession, caller: CallerIdentity, separation_id: UUID) -> SeparationOut:
    """Retrieve a separation record after branch/department ABAC and note redaction."""
    assert_any_role_permission(caller, ("employee.lifecycle.manage", "employee.view"))
    await apply_caller_rls_context(session, caller)
    separation, _ = await _load_separation_and_employee(session, separation_id, caller.company_id)
    emp, assignment = await load_employee_and_primary_assignment(session, separation.employee_id, company_id=caller.company_id)
    action = "employee.lifecycle.manage" if has_any_role_permission(caller, ("employee.lifecycle.manage",)) else "employee.view"
    await enforce_employee_access(
        session, caller=caller, emp=emp, assignment=assignment, action=action, sensitivity_class="CONFIDENTIAL", resource_type="SEPARATION", resource_id=separation.separation_id
    )
    return _to_separation_out(separation, include_exit_notes=("HR_ADMIN" in caller.roles))


# @nist ac-6 "Enforce branch ABAC & strip exit notes for non-HR_ADMIN callers"
async def list_separations(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    separation_status: str | None = None,
    employee_id: UUID | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[SeparationOut]:
    """List separation records within caller company & fail-closed ABAC scope."""
    await apply_caller_rls_context(session, caller)
    stmt = (
        select(HrSeparations)
        .join(HrEmployees, HrEmployees.employee_id == HrSeparations.employee_id)
        .where(HrEmployees.company_id == caller.company_id)
        .order_by(HrSeparations.last_working_day.desc(), HrSeparations.separation_id.desc())
    )
    if separation_status is not None:
        stmt = stmt.where(HrSeparations.separation_status == separation_status)
    if employee_id is not None:
        stmt = stmt.where(HrSeparations.employee_id == employee_id)

    stmt = apply_lifecycle_employee_abac(stmt, caller)
    include_notes = "HR_ADMIN" in caller.roles
    rows = (await session.execute(stmt.limit(limit).offset(offset))).scalars().all()
    return [_to_separation_out(row, include_exit_notes=include_notes) for row in rows]
