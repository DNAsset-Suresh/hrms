"""Read/list query helpers for Onboarding Templates & Checklists (Module H3)."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CallerIdentity
from app.core.errors import ForbiddenError
from app.models.h1_org import HrBranches, HrDesignations
from app.models.h2_employees import HrEmployees
from app.models.h3_talent import HrChecklistItems, HrChecklists, HrChecklistTemplates
from app.schemas.talent import ChecklistItemOut, ChecklistOut


async def list_checklist_templates(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    checklist_type: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[HrChecklistTemplates]:
    """List onboarding/offboarding templates visible inside caller's company."""
    company_branches = select(HrBranches.branch_id).where(HrBranches.company_id == caller.company_id)
    company_desigs = select(HrDesignations.designation_id).where(
        HrDesignations.company_id == caller.company_id
    )
    company_users = select(HrEmployees.user_id).where(
        HrEmployees.company_id == caller.company_id, HrEmployees.user_id.is_not(None)
    )
    stmt = (
        select(HrChecklistTemplates)
        .where(
            or_(
                HrChecklistTemplates.branch_id.in_(company_branches),
                HrChecklistTemplates.designation_id.in_(company_desigs),
                and_(
                    HrChecklistTemplates.branch_id.is_(None),
                    HrChecklistTemplates.designation_id.is_(None),
                    or_(
                        HrChecklistTemplates.created_by_user_id.is_(None),
                        HrChecklistTemplates.created_by_user_id == caller.user_id,
                        HrChecklistTemplates.created_by_user_id.in_(company_users),
                    ),
                ),
            )
        )
        .order_by(HrChecklistTemplates.checklist_type.asc(), HrChecklistTemplates.created_at.desc())
    )
    if checklist_type is not None:
        stmt = stmt.where(HrChecklistTemplates.checklist_type == checklist_type.strip().upper())
    return list((await session.execute(stmt.limit(limit).offset(offset))).scalars().all())


def _resolve_checklist_target_employee(caller: CallerIdentity, employee_id: UUID | None) -> UUID | None:
    if {"HR_ADMIN", "COO"} & set(caller.roles):
        return employee_id
    if caller.employee_id is None:
        raise ForbiddenError("An employee profile is required to view onboarding checklists.")
    if employee_id is not None and employee_id != caller.employee_id:
        raise ForbiddenError("You can only view your own onboarding checklists.")
    return caller.employee_id


async def list_onboarding_checklists(
    session: AsyncSession,
    caller: CallerIdentity,
    *,
    employee_id: UUID | None = None,
    checklist_type: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[ChecklistOut]:
    """List company or self-scoped onboarding checklists with batch-loaded items."""
    target_emp_id = _resolve_checklist_target_employee(caller, employee_id)
    stmt = (
        select(HrChecklists)
        .join(HrEmployees, HrEmployees.employee_id == HrChecklists.employee_id)
        .where(HrEmployees.company_id == caller.company_id)
        .order_by(HrChecklists.created_at.desc())
    )
    if target_emp_id is not None:
        stmt = stmt.where(HrChecklists.employee_id == target_emp_id)
    if checklist_type is not None:
        stmt = stmt.where(HrChecklists.checklist_type == checklist_type.strip().upper())

    checklists = (await session.execute(stmt.limit(limit).offset(offset))).scalars().all()
    if not checklists:
        return []
    checklist_ids = [ch.checklist_id for ch in checklists]
    all_items = (
        await session.execute(
            select(HrChecklistItems)
            .where(HrChecklistItems.checklist_id.in_(checklist_ids))
            .order_by(HrChecklistItems.due_date.asc().nulls_last(), HrChecklistItems.item_code.asc())
        )
    ).scalars().all()
    items_by_cl: dict[UUID, list[ChecklistItemOut]] = {cid: [] for cid in checklist_ids}
    for item in all_items:
        items_by_cl[item.checklist_id].append(ChecklistItemOut.model_validate(item))
    return [
        ChecklistOut(
            checklist_id=ch.checklist_id,
            employee_id=ch.employee_id,
            checklist_type=ch.checklist_type,
            checklist_status=ch.checklist_status,
            items=items_by_cl[ch.checklist_id],
        )
        for ch in checklists
    ]


async def list_employee_onboarding_checklists(
    session: AsyncSession, company_id: UUID, employee_id: UUID
) -> list[dict[str, Any]]:
    """Return company-scoped onboarding checklists with batch-loaded items (avoids N+1)."""
    checklists = (
        await session.execute(
            select(HrChecklists)
            .join(HrEmployees, HrEmployees.employee_id == HrChecklists.employee_id)
            .where(HrChecklists.employee_id == employee_id, HrEmployees.company_id == company_id)
        )
    ).scalars().all()
    if not checklists:
        return []
    checklist_ids = [ch.checklist_id for ch in checklists]
    all_items = (
        await session.execute(select(HrChecklistItems).where(HrChecklistItems.checklist_id.in_(checklist_ids)))
    ).scalars().all()
    items_by_checklist: dict[UUID, list[HrChecklistItems]] = {cid: [] for cid in checklist_ids}
    for item in all_items:
        items_by_checklist[item.checklist_id].append(item)
    return [
        {
            "checklist_id": str(ch.checklist_id),
            "checklist_status": ch.checklist_status,
            "items": [
                {"item_code": i.item_code, "item_status": i.item_status}
                for i in items_by_checklist[ch.checklist_id]
            ],
        }
        for ch in checklists
    ]
