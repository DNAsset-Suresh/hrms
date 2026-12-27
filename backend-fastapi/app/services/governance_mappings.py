"""Role Mapping CRUD, dual-control SoD approval & versioning service (Module H10)."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import SharedCorePort, SharedRoleRecord
from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.models.h1_org import HrDesignations
from app.models.h10_governance import HrRoleMappings
from app.schemas.governance import AccessRoleOut, RoleMappingCreate, RoleMappingOut
from app.services.outbox import enqueue_outbox_event

_OVERALL_ADMIN_ALLOWED = frozenset({"PUBLIC_DIRECTORY", "INTERNAL"})


def _to_role_mapping_out(mapping: HrRoleMappings, designation_code: str) -> RoleMappingOut:
    return RoleMappingOut(
        role_mapping_id=mapping.role_mapping_id,
        designation_id=mapping.designation_id,
        designation_code=designation_code,
        unit_type=mapping.unit_type,
        shared_role_id=mapping.shared_role_id,
        role_code=mapping.role_code,
        scope_code=mapping.scope_code,
        allowed_classes=[str(c) for c in (mapping.allowed_classes or [])],
        denied_classes=[str(c) for c in (mapping.denied_classes or [])],
        version_no=mapping.version_no,
        mapping_status=mapping.mapping_status,
        proposed_by_user_id=mapping.proposed_by_user_id,
        approved_by_user_id=mapping.approved_by_user_id,
        is_approved=mapping.mapping_status == "APPROVED",
        created_by_user_id=mapping.created_by_user_id,
        valid_from=mapping.valid_from,
        valid_until=mapping.valid_until,
    )


async def list_access_roles(shared_core: SharedCorePort) -> list[AccessRoleOut]:
    """List the shared access roles a mapping can point to."""
    return [AccessRoleOut(shared_role_id=r.role_id, role_code=r.role_code) for r in await shared_core.list_roles()]


async def _resolve_role(shared_core: SharedCorePort, role_id: UUID) -> SharedRoleRecord:
    for role in await shared_core.list_roles():
        if role.role_id == role_id:
            return role
    raise ValidationAppError("That access role does not exist.", code="UNKNOWN_ACCESS_ROLE")


async def _close_replaced_mappings(session: AsyncSession, approved: HrRoleMappings, cutoff: datetime) -> None:
    """Close earlier approved mappings of the same title and unit for the same role."""
    rows = (
        await session.execute(
            select(HrRoleMappings).where(
                HrRoleMappings.designation_id == approved.designation_id,
                HrRoleMappings.unit_type == approved.unit_type,
                HrRoleMappings.role_code == approved.role_code,
                HrRoleMappings.role_mapping_id != approved.role_mapping_id,
                HrRoleMappings.mapping_status == "APPROVED",
            )
        )
    ).scalars().all()
    for prior in rows:
        prior.mapping_status = "CLOSED"
        prior.valid_until = cutoff


async def _load_designation(session: AsyncSession, caller: CallerIdentity, designation_id: UUID) -> HrDesignations:
    desig = (
        await session.execute(
            select(HrDesignations).where(
                HrDesignations.designation_id == designation_id,
                HrDesignations.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if desig is None:
        raise NotFoundError("Designation")
    return desig


async def _next_version(session: AsyncSession, designation_id: UUID, unit_type: str) -> int:
    max_ver = (
        await session.execute(
            select(func.coalesce(func.max(HrRoleMappings.version_no), 0)).where(
                HrRoleMappings.designation_id == designation_id,
                HrRoleMappings.unit_type == unit_type,
            )
        )
    ).scalar_one()
    return int(max_ver) + 1


# @nist ac-5 "A role mapping has no effect until a second person approves it; OVERALL_ADMIN stays limited"
async def create_role_mapping(
    session: AsyncSession, caller: CallerIdentity, payload: RoleMappingCreate, shared_core: SharedCorePort
) -> RoleMappingOut:
    """Propose a role mapping for a company designation."""
    if payload.valid_from is not None and payload.valid_from > datetime.now(UTC):
        raise ValidationAppError(
            "A mapping starts when it is approved and cannot be dated ahead.", code="MAPPING_START_NOT_SUPPORTED"
        )
    desig = await _load_designation(session, caller, payload.designation_id)
    role = await _resolve_role(shared_core, payload.shared_role_id)
    if role.role_code == "OVERALL_ADMIN" and (set(payload.allowed_classes) - _OVERALL_ADMIN_ALLOWED):
        raise ForbiddenError(
            "OVERALL_ADMIN cannot be granted CONFIDENTIAL or RESTRICTED sensitivity classes.",
            code="RESTRICTED_CLASS",
        )
    mapping = HrRoleMappings(
        designation_id=payload.designation_id,
        unit_type=payload.unit_type,
        shared_role_id=role.role_id,
        role_code=role.role_code,
        scope_code=payload.scope_code,
        allowed_classes=list(payload.allowed_classes),
        denied_classes=list(payload.denied_classes),
        version_no=await _next_version(session, payload.designation_id, payload.unit_type),
        mapping_status="PENDING",
        proposed_by_user_id=caller.user_id,
        valid_from=None,
        created_by_user_id=caller.user_id,
    )
    session.add(mapping)
    await session.commit()
    await session.refresh(mapping)
    return _to_role_mapping_out(mapping, desig.designation_code)


async def _load_pending(
    session: AsyncSession, caller: CallerIdentity, role_mapping_id: UUID
) -> tuple[HrRoleMappings, str]:
    row = (
        await session.execute(
            select(HrRoleMappings, HrDesignations.designation_code)
            .join(HrDesignations, HrDesignations.designation_id == HrRoleMappings.designation_id)
            .where(
                HrRoleMappings.role_mapping_id == role_mapping_id,
                HrDesignations.company_id == caller.company_id,
            )
            .with_for_update(of=HrRoleMappings)
        )
    ).one_or_none()
    if row is None:
        raise NotFoundError("Role mapping")
    mapping, desig_code = row
    if mapping.mapping_status != "PENDING":
        raise ConflictError(f"Role mapping is already {mapping.mapping_status.lower()}.")
    return mapping, desig_code


async def approve_role_mapping(
    session: AsyncSession, caller: CallerIdentity, role_mapping_id: UUID
) -> RoleMappingOut:
    """Approve a pending mapping; the approver must not be the proposer."""
    mapping, desig_code = await _load_pending(session, caller, role_mapping_id)
    if mapping.proposed_by_user_id == caller.user_id:
        raise ForbiddenError(
            "Segregation of duties: creator cannot approve own role mapping.",
            code="SOD_VIOLATION",
        )
    now = datetime.now(UTC)
    mapping.mapping_status = "APPROVED"
    mapping.approved_by_user_id = caller.user_id
    mapping.valid_from = now
    mapping.valid_until = None
    await _close_replaced_mappings(session, mapping, now)
    enqueue_outbox_event(
        session,
        aggregate_type="ROLE_MAPPING",
        aggregate_id=mapping.role_mapping_id,
        event_type="RoleMappingUpdated",
        payload={
            "role_mapping_id": mapping.role_mapping_id,
            "designation_code": desig_code,
            "version_no": mapping.version_no,
        },
    )
    await session.commit()
    await session.refresh(mapping)
    return _to_role_mapping_out(mapping, desig_code)


async def reject_role_mapping(
    session: AsyncSession, caller: CallerIdentity, role_mapping_id: UUID
) -> RoleMappingOut:
    """Turn down (or withdraw) a pending mapping, which then never takes effect."""
    mapping, desig_code = await _load_pending(session, caller, role_mapping_id)
    mapping.mapping_status = "REJECTED"
    await session.commit()
    await session.refresh(mapping)
    return _to_role_mapping_out(mapping, desig_code)


async def list_role_mappings(
    session: AsyncSession,
    *,
    company_id: UUID,
    designation_id: UUID | None = None,
    active_only: bool = False,
    limit: int = 100,
    offset: int = 0,
) -> list[RoleMappingOut]:
    """List designation role mappings scoped to caller company."""
    stmt = (
        select(HrRoleMappings, HrDesignations.designation_code)
        .join(HrDesignations, HrDesignations.designation_id == HrRoleMappings.designation_id)
        .where(HrDesignations.company_id == company_id)
        .order_by(HrDesignations.designation_code.asc(), HrRoleMappings.version_no.desc())
    )
    if designation_id is not None:
        stmt = stmt.where(HrRoleMappings.designation_id == designation_id)
    if active_only:
        stmt = stmt.where(
            HrRoleMappings.mapping_status == "APPROVED",
            HrRoleMappings.valid_until.is_(None),
        )
    rows = (await session.execute(stmt.limit(limit).offset(offset))).all()
    return [_to_role_mapping_out(mapping, desig_code) for mapping, desig_code in rows]
