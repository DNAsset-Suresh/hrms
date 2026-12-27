"""Submodule B3.5 — CRMS persona catalogue & authority-checked access grants (Module H12)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import ConnectorBundle, PersonaDeltaPayload
from app.connectors.registry import get_connectors
from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.core.logging import get_correlation_id, get_logger
from app.models.h1_org import HrBoardMembers
from app.models.h2_employees import HrEmployees
from app.models.h12_district import HrAccessGrants, HrBranchDistricts, HrPersonaCatalogue
from app.pdp.rls import apply_caller_rls_context
from app.schemas.districts import AccessGrantOut, PersonaGrantCreate
from app.services.employee.directory import (
    enforce_employee_access,
    load_employee_and_primary_assignment,
)
from app.services.outbox import enqueue_outbox_event

logger = get_logger(__name__)


async def _resolve_office_district_codes(
    session: AsyncSession, scope_office_id: UUID | None
) -> tuple[str, ...]:
    if scope_office_id is None or not isinstance(session, AsyncSession):
        return ()
    rows = (
        await session.execute(
            select(HrBranchDistricts.district_code).where(
                HrBranchDistricts.branch_id == scope_office_id,
                HrBranchDistricts.is_active.is_(True),
            )
        )
    ).scalars().all()
    return tuple(sorted({str(code) for code in rows}))


async def _dispatch_persona_connectors(
    session: AsyncSession,
    *,
    connectors: ConnectorBundle | None,
    actor_user_id: UUID,
    subject_user_id: UUID,
    persona_code: str,
    grant_status: Literal["ACTIVE", "REVOKED"],
    grant_id: UUID,
    scope_office_id: UUID | None,
) -> None:
    conn = connectors or get_connectors()
    corr_id = get_correlation_id()
    district_codes = await _resolve_office_district_codes(session, scope_office_id)
    action = "CRMS_PERSONA_GRANT" if grant_status == "ACTIVE" else "CRMS_PERSONA_REVOKE"
    try:
        await conn.crms.publish_persona_delta(
            PersonaDeltaPayload(
                user_id=subject_user_id,
                persona_code=persona_code,
                grant_status=grant_status,
                district_codes=district_codes,
                correlation_id=corr_id,
            )
        )
        await conn.shared_core.write_audit_event(
            actor_user_id=actor_user_id,
            action=action,
            resource_type="CRMS_ACCESS_GRANT",
            resource_id=str(grant_id),
            correlation_id=corr_id,
        )
    except Exception:
        logger.warning(
            "Connector dispatch failed after commit for %s (%s); outbox event remains queued.",
            action,
            grant_id,
            exc_info=True,
        )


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


async def list_access_grants(
    session: AsyncSession,
    *,
    company_id: UUID,
    employee_id: UUID | None = None,
    active_only: bool = False,
    limit: int = 100,
    offset: int = 0,
) -> list[AccessGrantOut]:
    """List CRMS access grants scoped to caller company with optional employee/active filters."""
    stmt = (
        select(HrAccessGrants)
        .join(HrEmployees, HrEmployees.employee_id == HrAccessGrants.employee_id)
        .where(HrEmployees.company_id == company_id)
        .order_by(HrAccessGrants.valid_from.desc())
    )
    if employee_id is not None:
        stmt = stmt.where(HrAccessGrants.employee_id == employee_id)
    if active_only:
        stmt = stmt.where(HrAccessGrants.revoked_at.is_(None))
    grants = (await session.execute(stmt.limit(limit).offset(offset))).scalars().all()
    return [_build_access_grant_out(grant) for grant in grants]


def _enqueue_board_grant_outbox(
    session: AsyncSession, grant_id: UUID, bm: HrBoardMembers, persona: HrPersonaCatalogue
) -> None:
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


async def _grant_board_member_persona(
    session: AsyncSession,
    caller: CallerIdentity,
    persona: HrPersonaCatalogue,
    payload: PersonaGrantCreate,
    now: datetime,
    connectors: ConnectorBundle | None = None,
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
    _enqueue_board_grant_outbox(session, grant_id, bm, persona)
    await session.commit()
    await _dispatch_persona_connectors(
        session,
        connectors=connectors,
        actor_user_id=caller.user_id,
        subject_user_id=bm.user_id,
        persona_code=persona.persona_code,
        grant_status="ACTIVE",
        grant_id=grant_id,
        scope_office_id=payload.scope_office_id,
    )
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


def _enqueue_emp_grant_outbox(
    session: AsyncSession, grant: HrAccessGrants, persona: HrPersonaCatalogue
) -> None:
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
    connectors: ConnectorBundle | None = None,
) -> AccessGrantOut:
    if payload.employee_id is None:
        raise ValidationAppError("Specify employee_id or board_member_id.")
    await apply_caller_rls_context(session, caller)
    emp, assignment = await load_employee_and_primary_assignment(
        session, payload.employee_id, company_id=caller.company_id
    )
    if "OVERALL_ADMIN" not in caller.roles:
        await enforce_employee_access(
            session,
            caller=caller,
            emp=emp,
            assignment=assignment,
            action="employee.view",
            sensitivity_class="INTERNAL",
            resource_type="CRMS_ACCESS_GRANT",
        )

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
    _enqueue_emp_grant_outbox(session, grant, persona)
    await session.commit()
    await session.refresh(grant)
    await _dispatch_persona_connectors(
        session,
        connectors=connectors,
        actor_user_id=caller.user_id,
        subject_user_id=emp.user_id or emp.employee_id,
        persona_code=persona.persona_code,
        grant_status="ACTIVE",
        grant_id=grant.grant_id,
        scope_office_id=grant.scope_office_id,
    )
    return _build_access_grant_out(grant)


async def grant_crms_persona(
    session: AsyncSession,
    caller: CallerIdentity,
    payload: PersonaGrantCreate,
    *,
    connectors: ConnectorBundle | None = None,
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
        return await _grant_board_member_persona(session, caller, persona, payload, now, connectors)
    return await _grant_employee_persona(session, caller, persona, payload, now, connectors)


async def _resolve_revocation_identity(
    session: AsyncSession, grant: HrAccessGrants
) -> tuple[UUID, str]:
    if not isinstance(session, AsyncSession):
        return grant.employee_id, "CRMS_PERSONA"
    uid = (
        await session.execute(select(HrEmployees.user_id).where(HrEmployees.employee_id == grant.employee_id))
    ).scalar_one_or_none()
    pcode = (
        await session.execute(
            select(HrPersonaCatalogue.persona_code).where(HrPersonaCatalogue.persona_id == grant.persona_id)
        )
    ).scalar_one_or_none()
    return (uid or grant.employee_id), (pcode or "CRMS_PERSONA")


# @nist au-2 "Audit CRMS persona grant revocation in transactional outbox"
async def revoke_crms_persona(
    session: AsyncSession,
    caller: CallerIdentity,
    grant_id: UUID,
    reason: str,
    *,
    connectors: ConnectorBundle | None = None,
) -> AccessGrantOut:
    """Revoke an active CRMS persona grant within caller company scope and emit RoleRevoked."""
    grant = (
        await session.execute(
            select(HrAccessGrants)
            .join(HrEmployees, HrEmployees.employee_id == HrAccessGrants.employee_id)
            .where(HrAccessGrants.grant_id == grant_id, HrEmployees.company_id == caller.company_id)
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
    subject_uid, persona_code = await _resolve_revocation_identity(session, grant)
    await _dispatch_persona_connectors(
        session,
        connectors=connectors,
        actor_user_id=caller.user_id,
        subject_user_id=subject_uid,
        persona_code=persona_code,
        grant_status="REVOKED",
        grant_id=grant.grant_id,
        scope_office_id=grant.scope_office_id,
    )
    return _build_access_grant_out(grant)
