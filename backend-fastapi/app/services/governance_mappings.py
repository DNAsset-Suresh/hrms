"""Role Mapping CRUD, dual-control SoD approval & versioning service (Module H10)."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationAppError
from app.core.identity_hydration import PENDING_APPROVAL_USER_ID
from app.models.h1_org import HrDesignations
from app.models.h10_governance import HrRoleMappings
from app.schemas.governance import RoleMappingCreate, RoleMappingOut
from app.services.outbox import enqueue_outbox_event

_OVERALL_ADMIN_ALLOWED = frozenset({"PUBLIC_DIRECTORY", "INTERNAL"})


def _to_role_mapping_out(mapping: HrRoleMappings, designation_code: str) -> RoleMappingOut:
    return RoleMappingOut(
        role_mapping_id=mapping.role_mapping_id,
        designation_id=mapping.designation_id,
        designation_code=designation_code,
        unit_type=mapping.unit_type,
        shared_role_id=mapping.shared_role_id,
        scope_code=mapping.scope_code,
        allowed_classes=[str(c) for c in (mapping.allowed_classes or [])],
        denied_classes=[str(c) for c in (mapping.denied_classes or [])],
        version_no=mapping.version_no,
        approved_by_user_id=mapping.approved_by_user_id,
        is_approved=mapping.approved_by_user_id != PENDING_APPROVAL_USER_ID,
        created_by_user_id=mapping.created_by_user_id,
        valid_from=mapping.valid_from,
        valid_until=mapping.valid_until,
    )


async def _supersede_active_mappings(
    session: AsyncSession, *, designation_id: UUID, unit_type: str, cutoff: datetime
) -> None:
    active_rows = (
        await session.execute(
            select(HrRoleMappings).where(
                HrRoleMappings.designation_id == designation_id,
                HrRoleMappings.unit_type == unit_type,
                HrRoleMappings.approved_by_user_id != PENDING_APPROVAL_USER_ID,
                HrRoleMappings.valid_until.is_(None),
            )
        )
    ).scalars().all()
    for prior in active_rows:
        prior.valid_until = cutoff


async def _validate_role_mapping_inputs(
    session: AsyncSession, caller: CallerIdentity, payload: RoleMappingCreate
) -> HrDesignations:
    desig = (
        await session.execute(
            select(HrDesignations).where(
                HrDesignations.designation_id == payload.designation_id,
                HrDesignations.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if desig is None:
        raise NotFoundError("Designation")
    if desig.designation_code == "OVERALL_ADMIN" and (set(payload.allowed_classes) - _OVERALL_ADMIN_ALLOWED):
        raise ForbiddenError(
            "OVERALL_ADMIN cannot be granted CONFIDENTIAL or RESTRICTED sensitivity classes.",
            code="RESTRICTED_CLASS",
        )
    if payload.approved_by_user_id == PENDING_APPROVAL_USER_ID:
        raise ValidationAppError("Reserved sentinel UUID cannot be used as approver.")
    if payload.approved_by_user_id is not None and payload.approved_by_user_id == caller.user_id:
        raise ForbiddenError(
            "Segregation of duties: creator cannot self-approve role mapping.",
            code="SOD_VIOLATION",
        )
    return desig


# @nist ac-5 "Enforce dual-control approval and OVERALL_ADMIN restriction on role mappings"
async def create_role_mapping(
    session: AsyncSession, caller: CallerIdentity, payload: RoleMappingCreate
) -> RoleMappingOut:
    """Create a pending or dual-approved role mapping revision for a company designation."""
    desig = await _validate_role_mapping_inputs(session, caller, payload)
    max_ver = (
        await session.execute(
            select(func.coalesce(func.max(HrRoleMappings.version_no), 0)).where(
                HrRoleMappings.designation_id == payload.designation_id,
                HrRoleMappings.unit_type == payload.unit_type,
            )
        )
    ).scalar_one()
    now = datetime.now(UTC)
    effective_from = payload.valid_from or now
    approver = payload.approved_by_user_id or PENDING_APPROVAL_USER_ID
    if approver != PENDING_APPROVAL_USER_ID:
        await _supersede_active_mappings(
            session, designation_id=payload.designation_id, unit_type=payload.unit_type, cutoff=effective_from
        )

    mapping = HrRoleMappings(
        designation_id=payload.designation_id,
        unit_type=payload.unit_type,
        shared_role_id=payload.shared_role_id,
        scope_code=payload.scope_code,
        allowed_classes=list(payload.allowed_classes),
        denied_classes=list(payload.denied_classes),
        version_no=int(max_ver) + 1,
        approved_by_user_id=approver,
        valid_from=effective_from,
        created_by_user_id=caller.user_id,
    )
    session.add(mapping)
    await session.flush()
    if approver != PENDING_APPROVAL_USER_ID:
        enqueue_outbox_event(
            session,
            aggregate_type="ROLE_MAPPING",
            aggregate_id=mapping.role_mapping_id,
            event_type="RoleMappingUpdated",
            payload={
                "role_mapping_id": mapping.role_mapping_id,
                "designation_code": desig.designation_code,
                "version_no": mapping.version_no,
            },
        )
    await session.commit()
    await session.refresh(mapping)
    return _to_role_mapping_out(mapping, desig.designation_code)


async def approve_role_mapping(
    session: AsyncSession, caller: CallerIdentity, role_mapping_id: UUID
) -> RoleMappingOut:
    """Approve a pending role mapping revision with strict creator != approver SoD."""
    row = (
        await session.execute(
            select(HrRoleMappings, HrDesignations.designation_code)
            .join(HrDesignations, HrDesignations.designation_id == HrRoleMappings.designation_id)
            .where(
                HrRoleMappings.role_mapping_id == role_mapping_id,
                HrDesignations.company_id == caller.company_id,
            )
            .with_for_update()
        )
    ).one_or_none()
    if row is None:
        raise NotFoundError("Role mapping")
    mapping, desig_code = row
    if mapping.approved_by_user_id != PENDING_APPROVAL_USER_ID:
        raise ConflictError("Role mapping is already approved.")
    if mapping.created_by_user_id is not None and mapping.created_by_user_id == caller.user_id:
        raise ForbiddenError(
            "Segregation of duties: creator cannot approve own role mapping.",
            code="SOD_VIOLATION",
        )

    now = datetime.now(UTC)
    await _supersede_active_mappings(
        session, designation_id=mapping.designation_id, unit_type=mapping.unit_type, cutoff=now
    )
    mapping.approved_by_user_id = caller.user_id
    mapping.valid_from = min(mapping.valid_from, now)
    mapping.valid_until = None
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
            HrRoleMappings.approved_by_user_id != PENDING_APPROVAL_USER_ID,
            HrRoleMappings.valid_until.is_(None),
        )
    rows = (await session.execute(stmt.limit(limit).offset(offset))).all()
    return [_to_role_mapping_out(mapping, desig_code) for mapping, desig_code in rows]
