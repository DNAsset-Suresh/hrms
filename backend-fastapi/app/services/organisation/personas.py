"""Submodule B3.5 — CRMS persona catalogue & authority-checked access grants (Module H12)."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h1_org import HrBoardMembers
from app.models.h2_employees import HrEmployees
from app.models.h12_district import HrAccessGrants, HrPersonaCatalogue
from app.schemas.districts import AccessGrantOut, PersonaGrantCreate
from app.services.outbox import enqueue_outbox_event


# @nist ac-6 "Enforce grantable_by authority and branch ABAC scope for CRMS personas"
def assert_persona_grant_authorized(
    caller: CallerIdentity,
    *,
    grantable_by: list[str],
    scope_type: str,
    scope_office_id: UUID | None,
    caller_department_code: str | None,
) -> None:
    """Enforce HR-FR-061 grantable_by authority (System Admin vs Department Admin)."""
    if scope_type == "DISTRICT" and scope_office_id is None:
        raise ValidationAppError("DISTRICT-scoped personas require scope_office_id.")

    if "OVERALL_ADMIN" in caller.roles and "SYSTEM_ADMIN" in grantable_by:
        return

    if "DEPARTMENT_HEAD" in caller.roles or "DEPARTMENT_MANAGER" in caller.roles:
        if not caller_department_code:
            raise ForbiddenError("Department admin must specify caller_department_code.")
        dept_token = f"DEPARTMENT_ADMIN:{caller_department_code.strip().upper()}"
        if dept_token not in grantable_by:
            raise ForbiddenError(f"Department '{caller_department_code}' cannot grant this CRMS persona.")
        if scope_office_id is not None and caller.assigned_branch_ids and scope_office_id not in caller.assigned_branch_ids:
            raise ForbiddenError("Department admin cannot grant district access outside assigned branch scope.")
        return

    raise ForbiddenError("Caller lacks authority to grant this CRMS persona.")


async def list_personas(
    session: AsyncSession, *, limit: int = 100, offset: int = 0
) -> list[HrPersonaCatalogue]:
    """List CRMS personas with deterministic ordering and bounded pagination."""
    stmt = (
        select(HrPersonaCatalogue)
        .order_by(HrPersonaCatalogue.system_code.asc(), HrPersonaCatalogue.persona_code.asc())
        .limit(limit)
        .offset(offset)
    )
    return list((await session.execute(stmt)).scalars().all())


async def _grant_board_member_persona(
    session: AsyncSession,
    caller: CallerIdentity,
    persona: HrPersonaCatalogue,
    payload: PersonaGrantCreate,
    now: datetime,
) -> AccessGrantOut:
    # HR-FR-062: non-employee Board directors link via hr_board_members without employee payroll row.
    bm = (
        await session.execute(
            select(HrBoardMembers).where(
                HrBoardMembers.board_member_id == payload.board_member_id,
                HrBoardMembers.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if bm is None:
        raise NotFoundError("Board member")

    grant_id = uuid4()
    enqueue_outbox_event(
        session,
        aggregate_type="CRMS_ACCESS_GRANT",
        aggregate_id=grant_id,
        event_type="RoleGranted",
        payload={
            "grant_id": grant_id,
            "board_member_id": bm.board_member_id,
            "user_id": bm.user_id,
            "persona_code": persona.persona_code,
            "role_ids": [str(r) for r in persona.role_ids],
            "scope_type": persona.scope_type,
        },
    )
    await session.commit()
    return AccessGrantOut(
        grant_id=grant_id,
        employee_id=None,
        board_member_id=bm.board_member_id,
        persona_id=persona.persona_id,
        scope_office_id=payload.scope_office_id,
        granted_by_user_id=caller.user_id,
        reason=payload.reason,
        valid_from=now,
        revoked_at=None,
    )


def _build_access_grant_out(grant: HrAccessGrants) -> AccessGrantOut:
    return AccessGrantOut(
        grant_id=grant.grant_id,
        employee_id=grant.employee_id,
        persona_id=grant.persona_id,
        scope_office_id=grant.scope_office_id,
        granted_by_user_id=grant.granted_by_user_id,
        reason=grant.reason,
        valid_from=grant.valid_from,
        revoked_at=grant.revoked_at,
    )


async def _grant_employee_persona(
    session: AsyncSession,
    caller: CallerIdentity,
    persona: HrPersonaCatalogue,
    payload: PersonaGrantCreate,
    now: datetime,
) -> AccessGrantOut:
    if payload.employee_id is None:
        raise ValidationAppError("Specify employee_id or board_member_id.")
    emp = (
        await session.execute(
            select(HrEmployees.employee_id).where(
                HrEmployees.employee_id == payload.employee_id,
                HrEmployees.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if emp is None:
        raise NotFoundError("Employee")

    grant = HrAccessGrants(
        employee_id=payload.employee_id,
        persona_id=persona.persona_id,
        scope_office_id=payload.scope_office_id,
        granted_by_user_id=caller.user_id,
        reason=payload.reason,
        valid_from=now,
        created_by_user_id=caller.user_id,
    )
    session.add(grant)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="CRMS_ACCESS_GRANT",
        aggregate_id=grant.grant_id,
        event_type="RoleGranted",
        payload={
            "grant_id": grant.grant_id,
            "employee_id": grant.employee_id,
            "persona_code": persona.persona_code,
            "role_ids": [str(r) for r in persona.role_ids],
            "scope_office_id": grant.scope_office_id,
        },
    )
    await session.commit()
    await session.refresh(grant)
    return _build_access_grant_out(grant)


async def grant_crms_persona(
    session: AsyncSession, caller: CallerIdentity, payload: PersonaGrantCreate
) -> AccessGrantOut:
    """Grant a CRMS persona to an employee or non-employee Board director."""
    persona = (
        await session.execute(
            select(HrPersonaCatalogue).where(HrPersonaCatalogue.persona_id == payload.persona_id)
        )
    ).scalar_one_or_none()
    if persona is None:
        raise NotFoundError("CRMS Persona")

    assert_persona_grant_authorized(
        caller,
        grantable_by=persona.grantable_by,
        scope_type=persona.scope_type,
        scope_office_id=payload.scope_office_id,
        caller_department_code=payload.caller_department_code,
    )
    now = datetime.now(UTC)
    if payload.board_member_id is not None and payload.employee_id is None:
        return await _grant_board_member_persona(session, caller, persona, payload, now)
    return await _grant_employee_persona(session, caller, persona, payload, now)


# @nist au-2 "Audit CRMS persona grant revocation in transactional outbox"
async def revoke_crms_persona(
    session: AsyncSession, caller: CallerIdentity, grant_id: UUID, reason: str
) -> AccessGrantOut:
    """Revoke an active CRMS persona grant within caller company scope and emit RoleRevoked."""
    grant = (
        await session.execute(
            select(HrAccessGrants)
            .join(HrEmployees, HrEmployees.employee_id == HrAccessGrants.employee_id)
            .where(
                HrAccessGrants.grant_id == grant_id,
                HrEmployees.company_id == caller.company_id,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if grant is None:
        raise NotFoundError("CRMS access grant")
    if grant.revoked_at is not None:
        raise ConflictError("Access grant is already revoked.")

    grant.revoked_at = datetime.now(UTC)
    enqueue_outbox_event(
        session,
        aggregate_type="CRMS_ACCESS_GRANT",
        aggregate_id=grant.grant_id,
        event_type="RoleRevoked",
        payload={
            "grant_id": grant.grant_id,
            "employee_id": grant.employee_id,
            "persona_id": grant.persona_id,
            "revoked_by_user_id": caller.user_id,
            "reason": reason,
        },
    )
    await session.commit()
    await session.refresh(grant)
    return _build_access_grant_out(grant)
