"""Post-commit peer ConnectorBundle dispatchers for Lifecycle Movers & Separations."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.protocols import (
    AccessRequestSubmission,
    ConnectorBundle,
    NotificationMessage,
    PersonaDeltaPayload,
)
from app.connectors.registry import get_connectors
from app.core.logging import get_correlation_id, get_logger
from app.models.h2_employees import HrEmployees
from app.models.h12_district import HrBranchDistricts, HrPersonaCatalogue
from app.services.lifecycle.events import MAX_LEAVER_REVOCATION_SLA_SECONDS

logger = get_logger(__name__)


@dataclass(frozen=True)
class RotatedGrantDelta:
    """CRMS persona delta captured during a lifecycle transaction for post-commit emit."""

    persona_id: UUID
    grant_status: Literal["ACTIVE", "REVOKED"]
    scope_office_id: UUID | None


@dataclass(frozen=True)
class MoverDispatchRequest:
    """Compact payload for post-commit MOVER connector dispatches."""

    actor_user_id: UUID
    employee_id: UUID
    lifecycle_event_id: UUID
    event_type: str
    prov_id: UUID | None
    requested_roles: tuple[str, ...]
    rotated_grants: list[RotatedGrantDelta]
    now: datetime


@dataclass(frozen=True)
class LeaverDispatchRequest:
    """Compact payload for post-commit <=1h LEAVER connector dispatches."""

    actor_user_id: UUID
    employee_id: UUID
    separation_id: UUID
    prov_id: UUID
    primary_branch_id: UUID | None
    revoked_grants: list[RotatedGrantDelta]
    exit_time: datetime


async def _load_dispatch_metadata(
    session: AsyncSession,
    *,
    employee_id: UUID,
    deltas: list[RotatedGrantDelta],
    extra_branch_id: UUID | None = None,
) -> tuple[UUID | None, dict[UUID, str], dict[UUID, tuple[str, ...]]]:
    if not isinstance(session, AsyncSession):
        return None, {}, {}
    emp_user_id = (
        await session.execute(select(HrEmployees.user_id).where(HrEmployees.employee_id == employee_id))
    ).scalar_one_or_none()
    persona_ids = {d.persona_id for d in deltas}
    persona_map: dict[UUID, str] = {}
    if persona_ids:
        rows = (
            await session.execute(
                select(HrPersonaCatalogue.persona_id, HrPersonaCatalogue.persona_code).where(
                    HrPersonaCatalogue.persona_id.in_(persona_ids)
                )
            )
        ).all()
        persona_map = {pid: code for pid, code in rows}
    branch_ids = {d.scope_office_id for d in deltas if d.scope_office_id is not None}
    if extra_branch_id is not None:
        branch_ids.add(extra_branch_id)
    branch_districts: dict[UUID, list[str]] = {}
    if branch_ids:
        d_rows = (
            await session.execute(
                select(HrBranchDistricts.branch_id, HrBranchDistricts.district_code).where(
                    HrBranchDistricts.branch_id.in_(branch_ids),
                    HrBranchDistricts.is_active.is_(True),
                )
            )
        ).all()
        for bid, code in d_rows:
            branch_districts.setdefault(bid, []).append(str(code))
    return emp_user_id, persona_map, {bid: tuple(sorted(set(c))) for bid, c in branch_districts.items()}


async def _emit_crms_deltas(
    conn: ConnectorBundle,
    *,
    emp_user_id: UUID | None,
    deltas: list[RotatedGrantDelta],
    persona_map: dict[UUID, str],
    district_map: dict[UUID, tuple[str, ...]],
    corr_id: str,
) -> None:
    if emp_user_id is None:
        return
    for delta in deltas:
        persona_code = persona_map.get(delta.persona_id)
        if not persona_code:
            continue
        districts = district_map.get(delta.scope_office_id, ()) if delta.scope_office_id else ()
        await conn.crms.publish_persona_delta(
            PersonaDeltaPayload(
                user_id=emp_user_id,
                persona_code=persona_code,
                grant_status=delta.grant_status,
                district_codes=districts,
                correlation_id=corr_id,
            )
        )


async def _send_mover_calls(
    conn: ConnectorBundle,
    req: MoverDispatchRequest,
    emp_user_id: UUID | None,
    persona_map: dict[UUID, str],
    district_map: dict[UUID, tuple[str, ...]],
    corr_id: str,
) -> None:
    if req.prov_id is not None and emp_user_id is not None:
        await conn.shared_core.submit_access_request(
            AccessRequestSubmission(
                provisioning_request_id=req.prov_id,
                user_id=emp_user_id,
                request_type="MOVER",
                requested_roles=req.requested_roles,
                sla_deadline_iso=(req.now + timedelta(days=1)).isoformat(),
                correlation_id=corr_id,
            )
        )
    await _emit_crms_deltas(
        conn, emp_user_id=emp_user_id, deltas=req.rotated_grants, persona_map=persona_map, district_map=district_map, corr_id=corr_id
    )
    await conn.shared_core.write_audit_event(
        actor_user_id=req.actor_user_id,
        action="MOVER_APPLY",
        resource_type="LIFECYCLE_EVENT",
        resource_id=str(req.lifecycle_event_id),
        correlation_id=corr_id,
    )
    if emp_user_id is not None:
        await conn.sales_notify.send_notification(
            NotificationMessage(
                recipient_user_id=emp_user_id,
                template_code="LIFECYCLE_EVENT_APPLIED",
                reference_type="LIFECYCLE_EVENT",
                reference_id=str(req.lifecycle_event_id),
                metadata={"event_type": req.event_type},
                correlation_id=corr_id,
            )
        )


async def dispatch_mover_connectors(
    session: AsyncSession, req: MoverDispatchRequest, *, connectors: ConnectorBundle | None = None
) -> None:
    """Dispatch Shared Core MOVER request, CRMS branch deltas, audit, and notification."""
    emp_user_id, persona_map, district_map = await _load_dispatch_metadata(
        session, employee_id=req.employee_id, deltas=req.rotated_grants
    )
    conn, corr_id = connectors or get_connectors(), get_correlation_id()
    try:
        await _send_mover_calls(conn, req, emp_user_id, persona_map, district_map, corr_id)
    except Exception:
        logger.warning(
            "Connector dispatch failed after mover apply (%s); outbox events remain queued.",
            req.lifecycle_event_id,
            exc_info=True,
        )


async def _send_leaver_calls(
    conn: ConnectorBundle,
    req: LeaverDispatchRequest,
    emp_user_id: UUID | None,
    persona_map: dict[UUID, str],
    district_map: dict[UUID, tuple[str, ...]],
    corr_id: str,
) -> None:
    if emp_user_id is not None:
        await conn.shared_core.submit_access_request(
            AccessRequestSubmission(
                provisioning_request_id=req.prov_id,
                user_id=emp_user_id,
                request_type="LEAVER",
                requested_roles=(),
                sla_deadline_iso=(req.exit_time + timedelta(seconds=MAX_LEAVER_REVOCATION_SLA_SECONDS)).isoformat(),
                correlation_id=corr_id,
            )
        )
    await _emit_crms_deltas(
        conn, emp_user_id=emp_user_id, deltas=req.revoked_grants, persona_map=persona_map, district_map=district_map, corr_id=corr_id
    )
    if req.revoked_grants:
        primary_districts = district_map.get(req.primary_branch_id, ()) if req.primary_branch_id else ()
        await conn.crms.notify_officer_availability(
            employee_id=req.employee_id,
            availability_status="SEPARATED",
            district_codes=primary_districts,
            correlation_id=corr_id,
        )
    await conn.shared_core.write_audit_event(
        actor_user_id=req.actor_user_id,
        action="LEAVER_EXIT",
        resource_type="SEPARATION",
        resource_id=str(req.separation_id),
        correlation_id=corr_id,
    )


async def dispatch_leaver_connectors(
    session: AsyncSession, req: LeaverDispatchRequest, *, connectors: ConnectorBundle | None = None
) -> None:
    """Dispatch <=1h Shared Core LEAVER revocation, CRMS revokes, and audit post-commit."""
    emp_user_id, persona_map, district_map = await _load_dispatch_metadata(
        session, employee_id=req.employee_id, deltas=req.revoked_grants, extra_branch_id=req.primary_branch_id
    )
    conn, corr_id = connectors or get_connectors(), get_correlation_id()
    try:
        await _send_leaver_calls(conn, req, emp_user_id, persona_map, district_map, corr_id)
    except Exception:
        logger.warning(
            "Connector dispatch failed after leaver exit (%s); outbox events remain queued.",
            req.separation_id,
            exc_info=True,
        )
