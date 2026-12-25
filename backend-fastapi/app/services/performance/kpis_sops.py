"""Submodule B6.2a — KPIs, KPI results & SOP publications/acknowledgements (Module H9)."""

from __future__ import annotations

from datetime import UTC, date, datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ConflictError, ForbiddenError, NotFoundError
from app.models.h1_org import HrDepartments
from app.models.h9_performance import (
    HrKpiResults,
    HrKpis,
    HrSopAcknowledgements,
    HrSopPublications,
)
from app.schemas.performance import KpiCreate, KpiResultCreate, SopPublicationCreate
from app.services.organisation import load_branch_in_company
from app.services.outbox import enqueue_outbox_event


async def _validate_kpi_scope(
    session: AsyncSession, caller: CallerIdentity, payload: KpiCreate
) -> None:
    if (
        "COO" not in caller.roles
        and "DEPARTMENT_HEAD" in caller.roles
        and (
            payload.owner_department_id is None
            or payload.owner_department_id not in caller.department_subtree_ids
        )
    ):
        raise ForbiddenError(
            "Department Head can only create KPIs for owned department subtrees.",
            code="OUT_OF_SCOPE",
        )
    if payload.owner_branch_id is not None:
        await load_branch_in_company(session, payload.owner_branch_id, caller.company_id)
    if payload.owner_department_id is not None:
        dept = (
            await session.execute(
                select(HrDepartments.department_id).where(
                    HrDepartments.department_id == payload.owner_department_id,
                    HrDepartments.company_id == caller.company_id,
                )
            )
        ).scalar_one_or_none()
        if dept is None:
            raise NotFoundError("Department")


async def create_kpi(
    session: AsyncSession, caller: CallerIdentity, payload: KpiCreate
) -> HrKpis:
    """Publish a KPI definition within COO company scope or Dept Head subtree scope."""
    await _validate_kpi_scope(session, caller, payload)
    kpi = HrKpis(
        company_id=caller.company_id,
        kpi_code=payload.kpi_code.strip().upper(),
        kpi_name=payload.kpi_name,
        unit=payload.unit,
        owner_branch_id=payload.owner_branch_id,
        owner_department_id=payload.owner_department_id,
        target_value=payload.target_value,
        valid_from=payload.valid_from,
        valid_until=payload.valid_until,
        created_by_user_id=caller.user_id,
    )
    session.add(kpi)
    await session.commit()
    await session.refresh(kpi)
    return kpi


async def list_kpis(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    limit: int = 100,
    offset: int = 0,
) -> list[HrKpis]:
    """List company KPIs respecting Department Head subtree ABAC scope and bounded pagination."""
    stmt = (
        select(HrKpis)
        .where(HrKpis.company_id == caller.company_id)
        .order_by(HrKpis.kpi_code.asc())
    )
    if (
        "COO" not in caller.roles
        and "HR_ADMIN" not in caller.roles
        and "CEO" not in caller.roles
        and "DEPARTMENT_HEAD" in caller.roles
        and caller.department_subtree_ids
    ):
        stmt = stmt.where(HrKpis.owner_department_id.in_(caller.department_subtree_ids))
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


async def record_kpi_result(
    session: AsyncSession, caller: CallerIdentity, payload: KpiResultCreate
) -> HrKpiResults:
    """Record actual KPI performance result inside caller's company."""
    kpi = (
        await session.execute(
            select(HrKpis.kpi_id).where(
                HrKpis.kpi_id == payload.kpi_id,
                HrKpis.company_id == caller.company_id,
            )
        )
    ).scalar_one_or_none()
    if kpi is None:
        raise NotFoundError("KPI")

    result = HrKpiResults(
        kpi_id=payload.kpi_id,
        period_start=payload.period_start,
        period_end=payload.period_end,
        actual_value=payload.actual_value,
        source=payload.source,
        created_by_user_id=caller.user_id,
    )
    session.add(result)
    await session.commit()
    await session.refresh(result)
    return result


async def _validate_sop_audience(
    session: AsyncSession, caller: CallerIdentity, payload: SopPublicationCreate
) -> None:
    dept_ids = payload.audience.department_ids
    if "COO" not in caller.roles and "DEPARTMENT_HEAD" in caller.roles and (
        not dept_ids or not set(dept_ids).issubset(set(caller.department_subtree_ids))
    ):
        raise ForbiddenError(
            "Department Head can only publish SOPs to own department subtree.",
            code="OUT_OF_SCOPE",
        )
    for branch_id in payload.audience.branch_ids:
        await load_branch_in_company(session, branch_id, caller.company_id)
    if dept_ids:
        found = set(
            (
                await session.execute(
                    select(HrDepartments.department_id).where(
                        HrDepartments.department_id.in_(dept_ids),
                        HrDepartments.company_id == caller.company_id,
                    )
                )
            )
            .scalars()
            .all()
        )
        if len(found) != len(set(dept_ids)):
            raise NotFoundError("Department")


async def publish_sop(
    session: AsyncSession, caller: CallerIdentity, payload: SopPublicationCreate
) -> HrSopPublications:
    """Publish an SOP to scoped branches/departments/designations (HR-FR-037)."""
    await _validate_sop_audience(session, caller, payload)

    sop = HrSopPublications(
        document_id=payload.document_id,
        title=payload.title,
        audience_json=payload.audience.model_dump(mode="json"),
        acknowledge_by=payload.acknowledge_by,
        published_by_user_id=caller.user_id,
        created_by_user_id=caller.user_id,
    )
    session.add(sop)
    await session.flush()
    enqueue_outbox_event(
        session,
        aggregate_type="SOP_PUBLICATION",
        aggregate_id=sop.sop_publication_id,
        event_type="SopPublished",
        payload={
            "sop_publication_id": sop.sop_publication_id,
            "acknowledge_by": sop.acknowledge_by.isoformat() if sop.acknowledge_by else None,
        },
    )
    await session.commit()
    await session.refresh(sop)
    return sop


async def acknowledge_sop(
    session: AsyncSession, caller: CallerIdentity, sop_publication_id: UUID
) -> HrSopAcknowledgements:
    """Record unique employee acknowledgement for an SOP publication."""
    if caller.employee_id is None:
        raise ForbiddenError("Employee profile required to acknowledge SOPs.")

    sop = (
        await session.execute(
            select(HrSopPublications.sop_publication_id).where(
                HrSopPublications.sop_publication_id == sop_publication_id
            )
        )
    ).scalar_one_or_none()
    if sop is None:
        raise NotFoundError("SOP publication")

    dup = (
        await session.execute(
            select(HrSopAcknowledgements.acknowledgement_id).where(
                HrSopAcknowledgements.sop_publication_id == sop_publication_id,
                HrSopAcknowledgements.employee_id == caller.employee_id,
            )
        )
    ).scalar_one_or_none()
    if dup is not None:
        raise ConflictError("SOP has already been acknowledged by this employee.")

    ack = HrSopAcknowledgements(
        sop_publication_id=sop_publication_id,
        employee_id=caller.employee_id,
        acknowledged_at=datetime.now(UTC),
    )
    session.add(ack)
    await session.commit()
    await session.refresh(ack)
    return ack


async def list_pending_sops_for_employee(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    today: date | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrSopPublications]:
    """List SOPs pending acknowledgement by the signed-in employee with bounded pagination."""
    _ = today
    if caller.employee_id is None:
        return []
    acked_subq = select(HrSopAcknowledgements.sop_publication_id).where(
        HrSopAcknowledgements.employee_id == caller.employee_id
    )
    stmt = (
        select(HrSopPublications)
        .where(HrSopPublications.sop_publication_id.not_in(acked_subq))
        .order_by(HrSopPublications.created_at.desc())
        .limit(limit)
        .offset(offset)
    )
    return list((await session.execute(stmt)).scalars().all())
